import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import {
  ContractRegistry, contractFromJson, createGuard, defineContract, FileDeadLetterSink, FileReceiptStore, GuardRejectedError,
  JsonError, MemoryReceiptStore, parseStrictJson, unwrapOrThrow, verifyReceipt,
  type Contract, type GuardEnvelope, type GuardOptions, type GuardRequest, type JsonValue, type RejectedEnvelope,
} from "../src/index.js";
import { runCli } from "../src/run-cli.js";

const example = (name: string): string => readFileSync(join("examples", name), "utf8");
type Doc = Record<string, any>;
const invoiceDoc = (): Doc => JSON.parse(example("contract.json")) as Doc;
const webhookDoc = (): Doc => JSON.parse(example("contract-webhook.json")) as Doc;
const good = (): Doc => JSON.parse(example("payload-good.json")) as Doc;
const invoice = { workflow_id: "billing-sync", step_id: "create-invoice" };
const temp = mkdtempSync(join(tmpdir(), "payload-guard-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function guardFor(doc: Doc | Contract, options: Partial<GuardOptions> = {}) {
  const contract = "validator" in doc ? (doc as Contract) : contractFromJson(doc);
  const registry = new ContractRegistry().register(contract).pin(contract.contract_id, contract.contract_version);
  return createGuard({ registry, now: () => new Date("2027-01-01T00:00:00Z"), ...options });
}
const codes = (e: GuardEnvelope): string[] => e.field_violations.map((v) => `${v.code} ${v.path}`.trim());
function rejected(e: GuardEnvelope, status: RejectedEnvelope["status"], ...expected: string[]): RejectedEnvelope {
  assert.equal(e.status, status, JSON.stringify(e));
  assert.equal(e.forward, false);
  assert.ok(!("payload" in e), "a rejected envelope must not carry the payload");
  assert.match(e.payload_sha256 ?? "", /^[0-9a-f]{64}$/);
  for (const c of expected) assert.ok(codes(e).includes(c), `${c} not in ${codes(e).join("; ")}`);
  return e as RejectedEnvelope;
}
const checkInvoice = (change: (p: Doc) => void, doc = invoiceDoc()): Promise<GuardEnvelope> => {
  const payload = good();
  change(payload);
  return guardFor(doc)({ ...invoice, payload: JSON.stringify(payload) });
};

// ---------- Pass ----------

test("good payload passes, with every coercion recorded", async () => {
  const e = await guardFor(invoiceDoc())({ ...invoice, payload: example("payload-good.json") });
  assert.equal(e.status, "PASS", JSON.stringify(e));
  const payload = unwrapOrThrow(e) as Doc;
  assert.equal(payload["customer_id"], "cus_88");
  assert.equal(payload["line_items"][0].quantity, 2);
  assert.deepEqual(e.coercions.map((c) => [c.path, c.rule, c.before, c.after]), [
    ["/customer_id", "trim", " cus_88 ", "cus_88"],
    ["/line_items/0/quantity", "parse_number", "2", 2],
  ]);
  assert.equal(e.contract_version, "1.2.0");
});

test("the caller's object is never changed", async () => {
  const payload = good();
  const before = structuredClone(payload);
  assert.equal((await guardFor(invoiceDoc())({ ...invoice, payload })).status, "PASS");
  assert.deepEqual(payload, before);
});

test("objects from a vm sandbox, as in an n8n Code node, are accepted", async () => {
  const payload: unknown = runInNewContext(`(${example("payload-good.json")})`);
  assert.equal((await guardFor(invoiceDoc())({ ...invoice, payload })).status, "PASS");
});

// ---------- Renamed keys ----------

test("renamed required key is quarantined with a hint", async () => {
  const e = await checkInvoice((p) => { p["totalAmount"] = p["total_amount"]; delete p["total_amount"]; });
  rejected(e, "QUARANTINED", "MISSING_FIELD /total_amount", "UNKNOWN_FIELD /totalAmount");
  assert.equal(e.field_violations.find((v) => v.path === "/total_amount")?.hint, "Possibly renamed to /totalAmount");
});

test("renamed optional key is a soft warning, and the contract decides", async () => {
  const doc = invoiceDoc();
  doc["schema"].additionalProperties = true;
  const rename = (p: Doc): void => { p["customerEmail"] = p["customer_email"]; delete p["customer_email"]; };
  const held = rejected(await checkInvoice(rename, doc), "QUARANTINED", "POSSIBLE_RENAME /customerEmail");
  assert.equal(held.severity, "SOFT_WARN");
  const passed = await checkInvoice(rename, { ...doc, on_soft_warn: "pass" });
  assert.equal(passed.status, "PASS");
  assert.equal(passed.severity, "SOFT_WARN");
});

test("renamed key inside a list item is found", async () => {
  rejected(await checkInvoice((p) => { const i = p["line_items"][1]; i.SKU = i.sku; delete i.sku; }),
    "QUARANTINED", "MISSING_FIELD /line_items/1/sku", "UNKNOWN_FIELD /line_items/1/SKU");
});

// ---------- Nulls, types, placeholders ----------

test("injected nulls are quarantined, also where a coercion rule applies", async () => {
  const e = await checkInvoice((p) => { p["customer_id"] = null; p["line_items"][0].quantity = null; });
  rejected(e, "QUARANTINED", "NULL_VALUE /customer_id", "NULL_VALUE /line_items/0/quantity");
  assert.equal(e.coercions.length, 0);
});

test("type drift, enums and dates", async () => {
  rejected(await checkInvoice((p) => { p["status"] = "OPEN"; p["issued_on"] = "2026-02-30"; p["line_items"] = {}; }),
    "QUARANTINED", "ENUM_MISMATCH /status", "FORMAT_INVALID /issued_on", "TYPE_MISMATCH /line_items");
  rejected(await checkInvoice((p) => { p["line_items"] = []; }), "QUARANTINED", "CONSTRAINT_VIOLATION /line_items");
});

test("empty and placeholder identifiers", async () => {
  for (const id of ["undefined", "null", "NaN", "[object Object]", "{{ $json.id }}"]) {
    rejected(await checkInvoice((p) => { p["invoice_id"] = id; }), "QUARANTINED", "IDENTIFIER_PLACEHOLDER /invoice_id");
  }
  rejected(await checkInvoice((p) => { p["invoice_id"] = "  "; }), "QUARANTINED", "IDENTIFIER_EMPTY /invoice_id");
});

test("NaN, undefined, Infinity and dates in an object are blocked, not dropped", async () => {
  for (const bad of [NaN, Infinity, undefined, new Date(0), 1n]) {
    const payload = { ...good(), invoice_id: bad };
    const e = await guardFor(invoiceDoc())({ ...invoice, payload });
    assert.equal(e.status, "BLOCKED");
    assert.deepEqual(codes(e), ["NON_JSON_VALUE /invoice_id"]);
  }
});

// ---------- Coercion ----------

test("unsafe numeric strings are refused", async () => {
  for (const text of ["", "NaN", "Infinity", "1,000", "$5", "1e3", "007", "null", "0.1234567890123456789"]) {
    const e = await checkInvoice((p) => { p["line_items"][0].quantity = text; });
    rejected(e, "QUARANTINED", "COERCION_REFUSED /line_items/0/quantity");
  }
});

test("nothing is coerced without a rule", async () => {
  const doc = invoiceDoc();
  doc["coercions"] = [];
  rejected(await checkInvoice(() => {}, doc), "QUARANTINED", "TYPE_MISMATCH /line_items/0/quantity");
});

test("a currency field cannot be given a converting rule", () => {
  const doc = invoiceDoc();
  doc["coercions"].push({ path: "/currency", rule: "parse_number" });
  assert.throws(() => contractFromJson(doc), /not allowed on currency field/);
});

// ---------- Money ----------

test("0.10 + 0.20 + 0.03 is exactly 0.33, and one cent off is caught", async () => {
  assert.equal((await checkInvoice(() => {})).status, "PASS");
  rejected(await checkInvoice((p) => { p["total_amount"] = "0.34"; }), "QUARANTINED", "SUM_MISMATCH /total_amount");
});

test("tolerance is inclusive and exact", async () => {
  const doc = invoiceDoc();
  doc["rules"].sums[0].tolerance = "0.01";
  assert.equal((await checkInvoice((p) => { p["total_amount"] = "0.34"; }, doc)).status, "PASS");
  rejected(await checkInvoice((p) => { p["total_amount"] = "0.35"; }, doc), "QUARANTINED", "SUM_MISMATCH /total_amount");
});

test("sums stay exact beyond what a float can hold", async () => {
  const set = (total: string) => (p: Doc): void => {
    p["line_items"][0].amount = "90071992547409930.01";
    p["line_items"][1].amount = "0.01";
    p["tax_amount"] = "0.00";
    p["total_amount"] = total;
  };
  assert.equal((await checkInvoice(set("90071992547409930.02"))).status, "PASS");
  rejected(await checkInvoice(set("90071992547409930.03")), "QUARANTINED", "SUM_MISMATCH /total_amount");
});

test("float drift in a numeric amount is caught, not rounded", async () => {
  const doc = invoiceDoc();
  doc["schema"].properties.total_amount = { type: "number" };
  const e = await checkInvoice((p) => { p["tax_amount"] = "0.00"; p["total_amount"] = 0.1 + 0.2; }, doc);
  rejected(e, "QUARANTINED", "MONEY_PRECISION /total_amount");
  assert.equal((await checkInvoice((p) => { p["tax_amount"] = "0.00"; p["total_amount"] = 0.3; }, doc)).status, "PASS");
});

test("decimal places follow the currency", async () => {
  rejected(await checkInvoice((p) => { p["currency"] = "JPY"; }), "QUARANTINED", "MONEY_PRECISION /total_amount");
  assert.equal((await checkInvoice((p) => { p["currency"] = "KWD"; p["tax_amount"] = "0.030"; })).status, "PASS");
  for (const c of ["usd", "XXQ", "US$"]) rejected(await checkInvoice((p) => { p["currency"] = c; }), "QUARANTINED", "FORMAT_INVALID /currency");
});

test("negative amounts need permission", async () => {
  rejected(await checkInvoice((p) => { p["tax_amount"] = "-0.03"; }), "QUARANTINED", "MONEY_NEGATIVE /tax_amount");
});

test("an item in another currency is caught", async () => {
  const doc = invoiceDoc();
  doc["schema"].properties.line_items.items.properties.currency = { type: "string", format: "currency" };
  doc["rules"].sums[0].item_currency_path = "/line_items/*/currency";
  const e = await checkInvoice((p) => { p["line_items"][0].currency = "USD"; p["line_items"][1].currency = "EUR"; }, doc);
  rejected(e, "QUARANTINED", "CURRENCY_MISMATCH /line_items/1/currency");
});

// ---------- Strict JSON ----------

test("malformed JSON is blocked and never quoted", async () => {
  for (const text of ["", "{", '{"a":1,}', "{'a':1}", "[1 2]", "NaN", '{"a":01}', "{} x", '{"a":"\n"}', '"\\x"', '"abc', '"abc\\']) {
    const e = await guardFor(invoiceDoc())({ ...invoice, payload: text });
    rejected(e, "BLOCKED", "MALFORMED_JSON");
    assert.equal(e.payload_sha256_basis, "raw_bytes");
  }
  rejected(await guardFor(invoiceDoc())({ ...invoice, payload: new Uint8Array([0x22, 0xff, 0x22]) }), "BLOCKED", "MALFORMED_JSON");
});

test("data JSON.parse would lose is blocked", async () => {
  const send = (payload: string): Promise<GuardEnvelope> => guardFor(invoiceDoc())({ ...invoice, payload });
  rejected(await send('{"total_amount":"1","total_amount":"2"}'), "BLOCKED", "DUPLICATE_KEY /total_amount");
  rejected(await send('{"invoice_id":12345678901234567891}'), "BLOCKED", "NUMBER_PRECISION_LOSS /invoice_id");
  rejected(await send('{"__proto__":{"admin":true}}'), "BLOCKED", "FORBIDDEN_KEY /__proto__");
  rejected(await send("[".repeat(100) + "]".repeat(100)), "BLOCKED", "MAX_DEPTH_EXCEEDED");
  rejected(await guardFor(invoiceDoc(), { max_bytes: 10 })({ ...invoice, payload: example("payload-good.json") }), "BLOCKED", "PAYLOAD_TOO_LARGE");
});

test("the strict parser agrees with JSON.parse on valid input", () => {
  for (const text of ['{"a":[1,-0.5,1e3,2.50,"\\u00e9\\n\\"",true,false,null,{}],"b":{"c":[]}}', " 0 ", '"/~"', "1.0E+2", "-0"]) {
    assert.deepEqual(parseStrictJson(text), JSON.parse(text) === 0 ? 0 : JSON.parse(text));
  }
  assert.throws(() => parseStrictJson("1e999"), JsonError);
});

// ---------- Fail closed ----------

test("unknown contracts are blocked, and the preview shows only types", async () => {
  const guard = guardFor(invoiceDoc());
  const e = rejected(await guard({ workflow_id: "billing-sync", step_id: "nope", payload: example("payload-good.json") }), "BLOCKED", "UNKNOWN_CONTRACT");
  assert.equal(e.contract_version, null);
  assert.equal((e.sanitized_preview as Doc)["total_amount"], "[string]");
  rejected(await guard({ ...invoice, contract_id: "no.such", payload: "{}" }), "BLOCKED", "UNKNOWN_CONTRACT");
  rejected(await guard({ ...invoice, contract_version: "9.9.9", payload: "{}" }), "BLOCKED", "CONTRACT_PIN_MISMATCH");
  rejected(await createGuard({ registry: new ContractRegistry() })({ ...invoice, payload: example("payload-good.json") }), "BLOCKED", "UNKNOWN_CONTRACT");
});

test("expired and future contracts are held", async () => {
  const run = (change: Doc): Promise<GuardEnvelope> => guardFor({ ...invoiceDoc(), ...change })({ ...invoice, payload: example("payload-good.json") });
  rejected(await run({ expires_at: "2027-01-01T00:00:00Z" }), "HOLD_FOR_HUMAN_REVIEW", "CONTRACT_EXPIRED");
  rejected(await run({ effective_from: "2027-01-01T00:00:01Z" }), "HOLD_FOR_HUMAN_REVIEW", "CONTRACT_NOT_YET_EFFECTIVE");
  assert.equal((await run({ expires_at: "2027-01-01T00:00:01Z" })).status, "PASS");
});

test("a broken request or a crash inside the check never passes or throws", async () => {
  const guard = guardFor(invoiceDoc());
  for (const bad of [null, undefined, "x", {}, { workflow_id: 1 }]) {
    assert.equal((await guard(bad as unknown as GuardRequest)).forward, false);
  }
  const broken = defineContract(meta(), z.any().superRefine(() => { throw new Error("customer pat@example.com"); }));
  const e = rejected(await guardFor(broken)({ ...invoice, payload: "{}" }), "HOLD_FOR_HUMAN_REVIEW", "INTERNAL_ERROR");
  assert.ok(!JSON.stringify(e).includes("pat@example.com"));
  const clock = guardFor(invoiceDoc(), { now: () => new Date(NaN) });
  rejected(await clock({ ...invoice, payload: example("payload-good.json") }), "HOLD_FOR_HUMAN_REVIEW", "INTERNAL_ERROR");
});

test("unwrapOrThrow turns the step red", async () => {
  const e = await guardFor(invoiceDoc())({ ...invoice, payload: "{}" });
  assert.throws(() => unwrapOrThrow(e), GuardRejectedError);
});

// ---------- Webhooks: headers, session, replay ----------

const payment = (change: Doc = {}): string => JSON.stringify({ payment_id: "pay_1", tenant_id: "acme", amount: "10.00", paid_at: "2026-12-31T10:00:00Z", ...change });
const event = (change: Partial<GuardRequest> = {}): GuardRequest => ({
  workflow_id: "payments", step_id: "webhook-in", headers: { "x-event-id": "evt_1" }, context: { tenant_id: "acme" }, payload: payment(), ...change,
});

test("missing, empty and repeated headers are blocked", async () => {
  const guard = guardFor(webhookDoc(), { receipts: new MemoryReceiptStore() });
  for (const headers of [{}, { "x-event-id": " " }, { "x-event-id": ["a", "b"] }, { "x-event-id": "a", "X-Event-Id": "b" }]) {
    rejected(await guard(event({ headers })), "BLOCKED", "MISSING_HEADER");
  }
  assert.equal((await guard(event({ headers: { "X-EVENT-ID": "evt_1" } }))).status, "PASS");
});

test("the tenant must match the session", async () => {
  const guard = guardFor(webhookDoc(), { receipts: new MemoryReceiptStore() });
  rejected(await guard(event({ payload: payment({ tenant_id: "globex" }) })), "BLOCKED", "CONTEXT_MISMATCH /tenant_id");
  rejected(await guard(event({ context: {} })), "BLOCKED", "MISSING_CONTEXT");
});

test("a replay is blocked and returns the first receipt", async () => {
  const guard = guardFor(webhookDoc(), { receipts: new MemoryReceiptStore() });
  const first = await guard(event());
  assert.equal(first.status, "PASS");
  const reordered = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(payment()) as Doc).reverse()));
  const again = rejected(await guard(event({ payload: reordered })), "BLOCKED", "REPLAY_DETECTED");
  assert.deepEqual(again.original_receipt, first.status === "PASS" && first.receipt);
  rejected(await guard(event({ payload: payment({ amount: "99.00" }) })), "HOLD_FOR_HUMAN_REVIEW", "IDEMPOTENCY_CONFLICT");
  assert.equal((await guard(event({ headers: { "x-event-id": "evt_2" } }))).status, "PASS");
});

test("a new contract version does not let an old message through again", async () => {
  const receipts = new MemoryReceiptStore();
  assert.equal((await guardFor(webhookDoc(), { receipts })(event())).status, "PASS");
  rejected(await guardFor({ ...webhookDoc(), contract_version: "2.1.0" }, { receipts })(event()), "BLOCKED", "REPLAY_DETECTED");
});

test("a rejected payload does not use up its key", async () => {
  const guard = guardFor(webhookDoc(), { receipts: new MemoryReceiptStore() });
  rejected(await guard(event({ payload: payment({ amount: "10.001" }) })), "QUARANTINED", "MONEY_PRECISION /amount");
  assert.equal((await guard(event())).status, "PASS");
});

test("of many deliveries at once, exactly one passes, across file stores", async () => {
  const directory = join(temp, "receipts");
  const results = await Promise.all(Array.from({ length: 20 }, () => guardFor(webhookDoc(), { receipts: new FileReceiptStore(directory) })(event())));
  assert.equal(results.filter((r) => r.status === "PASS").length, 1);
  assert.equal(results.filter((r) => codes(r).includes("REPLAY_DETECTED")).length, 19);
});

test("no receipt store, or a broken one, is a hold", async () => {
  rejected(await guardFor(webhookDoc())(event()), "HOLD_FOR_HUMAN_REVIEW", "RECEIPT_STORE_MISSING");
  const broken = { claim: () => Promise.reject(new Error("down")), release: () => {} };
  rejected(await guardFor(webhookDoc(), { receipts: broken })(event()), "HOLD_FOR_HUMAN_REVIEW", "RECEIPT_STORE_ERROR");
  const wrong = { claim: () => undefined as unknown as null, release: () => {} };
  rejected(await guardFor(webhookDoc(), { receipts: wrong })(event()), "HOLD_FOR_HUMAN_REVIEW", "RECEIPT_STORE_ERROR");
});

test("receipts show whether the data changed later", async () => {
  const e = await guardFor(invoiceDoc())({ ...invoice, payload: example("payload-good.json") });
  assert.ok(e.status === "PASS");
  assert.ok(verifyReceipt(e.receipt, e.payload));
  assert.ok(!verifyReceipt(e.receipt, { ...(e.payload as Record<string, JsonValue>), total_amount: "0.34" }));
  assert.ok(!verifyReceipt({ ...e.receipt, step_id: "other" }, e.payload));
});

// ---------- Redaction and dead letters ----------

test("nothing sensitive reaches the envelope or the dead-letter file", async () => {
  const file = join(temp, "dlq.jsonl");
  const payload = good();
  payload["notes"] = "gate code 9921";
  payload["status"] = "pat@example.com";
  payload["pat@example.com"] = 1;
  payload["line_items"][0].sku = "4111 1111 1111 1111";
  payload["line_items"][0].quantity = "x";
  const e = rejected(await guardFor(invoiceDoc(), { deadLetters: new FileDeadLetterSink(file) })({ ...invoice, payload: JSON.stringify(payload) }), "QUARANTINED");
  assert.deepEqual(e.routing, { queue: "billing-dead-letter", delivered: true });
  const written = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(written), e);
  for (const secret of ["9921", "pat@example.com", "4111"]) assert.ok(!written.includes(secret), secret);
});

test("a failing dead-letter sink is reported, and the payload still stops", async () => {
  const deadLetters = { send: () => Promise.reject(new Error("down")) };
  const e = rejected(await guardFor(invoiceDoc(), { deadLetters })({ ...invoice, payload: "{}" }), "QUARANTINED");
  assert.equal(e.routing.delivered, false);
});

// ---------- Contracts ----------

test("contracts that would skip a check are refused", () => {
  const broken: [string, (d: Doc) => void, RegExp][] = [
    ["unsupported keyword", (d) => { d["schema"].oneOf = []; }, /not supported/],
    ["typo in a rule path", (d) => { d["rules"].money[0].path = "/totl"; }, /not declared/],
    ["typo in a redact path", (d) => { d["redact"] = ["/note"]; }, /not declared/],
    ["no expiry decision", (d) => { delete d["expires_at"]; }, /expires_at/],
    ["no replay decision", (d) => { delete d["replay"]; }, /replay/],
    ["unknown setting", (d) => { d["on_warning"] = "pass"; }, /on_warning/],
    ["required field without a shape", (d) => { d["schema"].required.push("x"); }, /not in properties/],
    ["unknown format", (d) => { d["schema"].properties.notes.format = "phone"; }, /format/],
  ];
  for (const [name, change, message] of broken) {
    const doc = invoiceDoc();
    change(doc);
    assert.throws(() => contractFromJson(doc), message, name);
  }
});

test("versions never change and pins move only on request", () => {
  const registry = new ContractRegistry().register(contractFromJson(invoiceDoc())).pin("invoice.created", "1.2.0");
  assert.throws(() => registry.register(contractFromJson(invoiceDoc())), /already registered/);
  registry.register(contractFromJson({ ...invoiceDoc(), contract_version: "2.0.0" }));
  assert.equal(registry.pinned("billing-sync", "create-invoice")?.contract_version, "1.2.0");
  assert.throws(() => registry.pin("invoice.created", "2.0.0"), /already pinned/);
  registry.pin("invoice.created", "2.0.0", { replace: true });
  assert.equal(registry.pinned("billing-sync", "create-invoice")?.contract_version, "2.0.0");
  assert.throws(() => registry.pin("invoice.created", "3.0.0"), /not registered/);
});

// ---------- Native Zod ----------

const meta = () => ({
  contract_id: "zod.contract", contract_version: "1.0.0", ...invoice, expires_at: null, replay: { mode: "off" as const },
});

test("native Zod schemas work, and cannot change data unseen", async () => {
  const run = (schema: z.ZodTypeAny, payload: unknown): Promise<GuardEnvelope> => guardFor(defineContract(meta(), schema))({ ...invoice, payload: JSON.stringify(payload) });
  const strict = z.object({ total_amount: z.string(), kind: z.enum(["a", "b"]) }).strict();
  assert.equal((await run(strict, { total_amount: "1", kind: "a" })).status, "PASS");
  const e = await run(strict, { totalAmount: "1", kind: "hunter2" });
  rejected(e, "QUARANTINED", "MISSING_FIELD /total_amount", "UNKNOWN_FIELD /totalAmount", "ENUM_MISMATCH /kind");
  assert.equal(e.field_violations.find((v) => v.path === "/total_amount")?.hint, "Possibly renamed to /totalAmount");
  assert.ok(!JSON.stringify(e.field_violations).includes("hunter2"));
  rejected(await run(z.object({ a: z.string() }), { a: "x", b: 1 }), "QUARANTINED", "UNKNOWN_FIELD /b");
  rejected(await run(z.object({ a: z.coerce.number() }), { a: null }), "QUARANTINED", "SCHEMA_CHANGED_PAYLOAD /a");
  rejected(await run(z.object({ a: z.string().default("x") }), {}), "QUARANTINED", "SCHEMA_CHANGED_PAYLOAD /a");
});

// ---------- Command line ----------

async function cli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runCli(args, { out: (t) => { out += t; }, err: (t) => { err += t; } });
  return { code, out, err };
}

test("command line: exit codes and output", async () => {
  const contract = ["--contract", "examples/contract.json"];
  const pass = await cli(...contract, "--payload", "examples/payload-good.json", "--json");
  assert.equal(pass.code, 0);
  const shown = JSON.parse(pass.out) as Doc;
  assert.equal(shown["status"], "PASS");
  assert.ok(!("payload" in shown), "the payload is printed only on request");
  const emitted = await cli(...contract, "--payload", "examples/payload-good.json", "--json", "--emit-payload");
  assert.equal((JSON.parse(emitted.out) as Doc)["payload"].customer_id, "cus_88");
  const bad = await cli(...contract, "--payload", "examples/payload-bad.json", "--json");
  assert.equal(bad.code, 3);
  assert.equal((JSON.parse(bad.out) as Doc)["status"], "QUARANTINED");
  assert.equal((await cli(...contract, "--payload", "examples/payload-good.json", "--step", "other")).code, 1);
});

test("command line: every mistake exits non-zero with JSON", async () => {
  const invalid = join(temp, "invalid.json");
  writeFileSync(invalid, "{");
  const mistakes = [
    [], ["--nope"], ["--contract", "examples/contract.json"],
    ["--contract", "missing.json", "--payload", "examples/payload-good.json"],
    ["--contract", invalid, "--payload", "examples/payload-good.json"],
    ["--contract", "examples/contract.json", "--payload", "missing.json"],
    ["--contract", "examples/contract.json", "--payload", invalid],
  ];
  for (const args of mistakes) {
    const r = await cli(...args, "--json");
    assert.equal(r.code, 1, args.join(" "));
    assert.equal((JSON.parse(r.out) as Doc)["forward"], false);
  }
});

test("command line: replays are remembered between runs", async () => {
  const write = (name: string, text: string): string => { const f = join(temp, name); writeFileSync(f, text); return f; };
  const args = [
    "--contract", "examples/contract-webhook.json", "--payload", write("payment.json", payment()),
    "--headers", write("headers.json", '{"X-Event-Id":"evt_9"}'), "--context", write("context.json", '{"tenant_id":"acme"}'), "--json",
  ];
  assert.equal((await cli(...args)).code, 2, "no receipts folder is a hold");
  const receipts = ["--receipts", join(temp, "cli-receipts")];
  assert.equal((await cli(...args, ...receipts)).code, 0);
  assert.equal((await cli(...args, ...receipts)).code, 1);
});
