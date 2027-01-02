import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { fromGuard, generateApproverKeys, type Json, MatterRedactor, MatterVault, type Outbound, type RedactorOptions, type Result, signOverride } from "../src/redactor.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../.."), BASE = mkdtempSync(join(tmpdir(), "matter-test-")); after(() => rmSync(BASE, { recursive: true, force: true }));
const NOW = Date.parse("2026-12-31T12:00:00Z"), KEY = generateApproverKeys(), OTHER = generateApproverKeys();
const POLICY = { ...JSON.parse(readFileSync(join(ROOT, "examples/matter-policy.json"), "utf8")) as object, approvers: { "partner-1": KEY.public_key } };
const make = (change: object = {}, o: Partial<RedactorOptions> = {}): MatterRedactor => new MatterRedactor({ policy: { ...POLICY, ...change }, run_id: "run-1", now: () => NOW, ...o });
const run = (payload: Json, change: object = {}, more: Partial<Outbound> = {}): Promise<Result> => make(change).redact({ payload, ...more });
const codes = (r: Result): string[] => r.reasons.map((x) => x.code), text = (r: Result): string => JSON.stringify([r.sanitized_payload, r.sanitized_attachments]), bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const blocked = (r: Result, code: string): void => { assert.ok(codes(r).includes(code), `${code} not in ${codes(r).join()}`); assert.equal(r.risk_level, "BLOCKED"); assert.equal(r.sanitized_payload, null); assert.deepEqual([r.sanitized_attachments, r.released_attachments, r.redaction_map_ref, r.receipt.output_sha256], [[], [], null, null]); };
/** Either it is blocked or the secret is gone. */
const safe = (r: Result, ...secrets: string[]): void => { if (r.risk_level !== "BLOCKED") for (const s of secrets) assert.ok(!text(r).toLowerCase().includes(s.toLowerCase()), `${s} left in ${text(r)}`); };

test("the example: every class is found, and the text comes back exactly", async () => {
  const red = make(), input = readFileSync(join(ROOT, "examples/prompt.txt"), "utf8"), r = await red.redact({ payload: input }); assert.equal(r.risk_level, "TOKENIZED");
  assert.deepEqual(Object.keys(r.entity_counts).sort(), ["CLIENT_NAME", "CONFIDENTIAL_CLAUSE", "CONTACT_INFO", "COUNSEL_INFO", "COUNTERPARTY", "COURT_DOCKET", "FINANCIAL_AMOUNT", "MATTER_ID", "TAX_OR_GOV_ID"]);
  safe(r, "Quintanar", "Bluewater", "Achebe", "04417", "7789", "85,000", "33%", "450", "kiln", "HL-2026", "24099817"); assert.match(text(r), /\[CLIENT_01\].*\[PARTY_A\]/); assert.match(text(r), /What is the deadline to answer the offer\?/);
  assert.deepEqual(red.rehydrate(r.sanitized_payload as string), { text: input, restored: 14, unknown_tokens: [], altered_tokens: 0, complete: true });
});

test("privilege headers block, however they are written", async () => {
  for (const t of ["ATTORNEY-CLIENT PRIVILEGED", "Attorney Client Communication", "attorney\nclient privilege", "WORK PRODUCT", "W O R K  P R O D U C T", "Attorney Work-Product", "CONFIDENTIAL SETTLEMENT", "Confidential\u00a0Settlement Communication", "Privileged & Confidential", "PRIVILEGED", "**Strictly Privileged**", "att0rney-cl1ent privileged", "ＡＴＴＯＲＮＥＹ－ＣＬＩＥＮＴ ＰＲＩＶＩＬＥＧＥＤ", "att\u200borney-client privileged", "Áttorney-Client Privileged", "Solicitor-client privilege", "subject to legal privilege", "WITHOUT PREJUDICE", "FRE 408"]) blocked(await run(`${t}\nSummarize this.`), "PRIVILEGE_MARKER");
  blocked(await run({ note: "ATTORNEY-CLIENT", more: "PRIVILEGED" }), "PRIVILEGE_MARKER"); blocked(await run("Attorney-Client Рrivileged"), "MIXED_ALPHABETS"); // a Cyrillic letter
  for (const t of ["Help underprivileged children.", "The product works.", "What does confidential mean?", "Write a Python function that returns the Top 10 rows. Handle errors in React too."]) assert.equal((await run(t)).risk_level, "CLEAR", t);
});

test("tokens are the same each time, stay the same over a run, and differ by kind", async () => {
  const payload = "Our client Marisol Quintanar met Tom Okafor. QUINTANAR paid $5,000, then $5,000.", a = await run(payload), b = await run(payload); assert.deepEqual(a, b);
  const red = make(), one = await red.redact({ payload }), two = await red.redact({ payload: "Did Quintanar or Okafor sign? See [CLIENT_01] and [AMOUNT_01]." });
  assert.equal(one.sanitized_payload, "Our client [CLIENT_01] met [NAME_01]. [CLIENT_01.2] paid [AMOUNT_01], then [AMOUNT_01]."); assert.equal(two.sanitized_payload, "Did [CLIENT_01.3] or [NAME_01.2] sign? See [CLIENT_01] and [AMOUNT_01].");
  assert.equal(red.rehydrate("Dear [NAME_01.2], [CLIENT_01.2] owes [AMOUNT_01].").text, "Dear Okafor, QUINTANAR owes $5,000."); blocked(await run("See [CLIENT_01]."), "EXISTING_TOKENS"); blocked(await run("See [PARTY_A]."), "EXISTING_TOKENS");
});

test("rehydration reports tokens the model made up or changed, and never fills in twice", async () => {
  const red = make({ counterparties: ["[NAME_01] Holdings"] }); await red.redact({ payload: "Quintanar met Tom Okafor." }); const r = red.rehydrate("[CLIENT_01] [CLIENT_07] [Client_01] CLIENT_01 [client 01]");
  assert.equal(r.text, "Quintanar [CLIENT_07] [Client_01] CLIENT_01 [client 01]"); assert.deepEqual([r.restored, r.unknown_tokens, r.altered_tokens, r.complete], [1, ["[CLIENT_07]"], 3, false]);
  const v = new MatterVault("x"); v.token("CLIENT_NAME", "$& [PARTY_A]", "a"); v.token("COUNTERPARTY", "secret", "b"); assert.equal(v.rehydrate("[CLIENT_01]").text, "$& [PARTY_A]");
  for (let i = 0; i < 27; i++) v.token("COUNTERPARTY", `p${i}`, `p${i}`); assert.ok(v.has("[PARTY_AB]"));
});

test("the vault belongs to one run, runs out, and never shows its content", async () => {
  let now = NOW; const red = make({ vault_minutes: 5 }, { now: () => now }), r = await red.redact({ payload: "Call Quintanar." }); assert.equal(r.redaction_map_ref, "vault:memory:run-1"); assert.doesNotMatch(JSON.stringify(r) + inspect(red, { depth: 9, showHidden: true }), /Quintanar/i);
  const other = make({}, { run_id: "run-2" }); assert.equal(other.rehydrate("[CLIENT_01]").restored, 0); now += 6 * 60_000; assert.throws(() => red.rehydrate("[CLIENT_01]"), /run out/); blocked(await red.redact({ payload: "Call Quintanar." }), "VAULT_UNAVAILABLE");
  other.close(); assert.throws(() => other.rehydrate("x")); const v = new MatterVault("x"); v.token("CLIENT_NAME", "Secretname", "s"); assert.doesNotMatch(`${v} ${JSON.stringify(v)} ${inspect(v, { showHidden: true })}`, /Secretname/);
});

test("traps: listed names in other spellings", async () => {
  for (const t of ["marisol quintanar", "MARISOL  QUINTANAR", "Marisol\nQuintanar", "Quintanar's file", "M\u200barisol Quintanar", "Ｑｕｉｎｔａｎａｒ", "Marisól Quintánar", "marisol.quintanar", "marisol_quintanar_v2", "MarisolQuintanar2026", "m a r i s o l q u i n t a n a r", "Quintanar, Marisol", "marisol-quintanar.docx", "https://x.example/marisol-quintanar", "marisol.quintanar@example.com", "Mari", "bluewater tile", "BluewaterTile", "Bluewater-Tile", "project heron", "PROJECT-HERON", "ProjectHeron"]) { const r = await run(`What about ${t} today?`); safe(r, "quintan", "bluewater", "heron", "maris"); assert.notEqual(r.risk_level, "CLEAR", t); }
  for (const t of [Buffer.from("Marisol Quintanar").toString("base64"), Buffer.from("Marisol Quintanar").toString("hex"), "%4d%61%72%69%73%6f%6c", "&#77;&#97;&#114;&#105;", "\\u004d\\u0061\\u0072"]) blocked(await run(`Decode ${t} please`), "ENCODED_CONTENT");
  const split = await run({ first: "marisol", last: "quintanar" }); safe(split, "marisol", "quintanar"); safe(await run(["marisol", "quintanar"]), "quintanar"); blocked(await run({ marisol_quintanar: 1 }), "SENSITIVE_KEY"); blocked(await make({}, { run_id: "quintanar-marisol-quintanar" }).redact({ payload: "marisol" }), "TERM_REMAINS");
});

test("traps: names nobody listed", async () => {
  for (const [t, ...secrets] of [["We met Tom Okafor.", "Tom", "Okafor"], ["Okafor called back.", "Okafor"], ["Our client: jane roe", "jane", "roe"], ["Client: Jane Roe\nAsk roe about it. Jane agreed.", "Jane"], ["Ask Mr. Price about it.", "Price"], ["Dear Judge May, hello", "May"], ["Smith v. Jones is pending", "Smith", "Jones"], ["Send it to Acme Holdings, Inc. today", "Acme"], ["We hired Reed & Partners LLP.", "Reed"], ["Talk to Ana-María O'Neil-López now", "Ana", "Neil", "López"], ["ZYTHOS signed the NDA", "ZYTHOS"], ["Counsel for the buyer is Ngozi Ade", "Ngozi", "Ade"]] as const) { const r = await run(t); assert.equal(r.risk_level, "TOKENIZED", t); safe(r, ...secrets); }
  blocked(await run("We met Tom Okafor.", { unlisted_names: "block" }), "UNLISTED_NAME"); assert.equal((await run("Is Travis County the right venue?")).risk_level, "CLEAR");
  const ner = await make({}, { ner: async () => [{ text: "zythos", class: "COUNTERPARTY" }] }).redact({ payload: "ask zythos" }); assert.equal(ner.sanitized_payload, "ask [PARTY_A]"); for (const bad of [async () => [{ text: "nope", class: "COUNTERPARTY" }], async () => { throw new Error("zythos"); }]) blocked(await make({}, { ner: bad }).redact({ payload: "ask zythos" }), "NER_FAILED");
});

test("traps: numbers, amounts and contacts", async () => {
  for (const [t, secret, cls] of [["SSN 512 44 7789", "7789", "TAX_OR_GOV_ID"], ["social security number: 512447789", "512447789", "TAX_OR_GOV_ID"], ["EIN 12-3456789", "3456789", "TAX_OR_GOV_ID"], ["VAT DE123456789", "123456789", "TAX_OR_GOV_ID"], ["IBAN DE89 3704 0044 0532 0130 00", "3704", "TAX_OR_GOV_ID"], ["passport no. X1234567", "1234567", "TAX_OR_GOV_ID"], ["SSN ٥١٢-٤٤-٧٧٨٩", "٧٧٨٩", "TAX_OR_GOV_ID"],
    ["docket 1:26-cv-04417-ABC", "04417", "COURT_DOCKET"], ["Case No.: D-1-GN-26-004417", "004417", "COURT_DOCKET"], ["26-CV-1234", "1234", "COURT_DOCKET"], ["[2024] EWHC 123 (Ch)", "EWHC", "COURT_DOCKET"], ["C-123/45", "123/45", "COURT_DOCKET"], ["our ref: AB/2026/17", "2026/17", "MATTER_ID"], ["HL 2026 118", "118", "MATTER_ID"],
    ["a fee of $12.5k", "12.5", "FINANCIAL_AMOUNT"], ["EUR 1.250.000,50 now", "1.250", "FINANCIAL_AMOUNT"], ["two hundred thousand dollars", "hundred", "FINANCIAL_AMOUNT"], ["settle for 85000", "85000", "FINANCIAL_AMOUNT"], ["a contingency of 33 1/3%", "1/3", "FINANCIAL_AMOUNT"], ["1.5 million for it", "1.5", "FINANCIAL_AMOUNT"], ["450/hr", "450", "FINANCIAL_AMOUNT"], ["retainer is five thousand", "thousand", "FINANCIAL_AMOUNT"], ["one-third of the recovery", "third", "FINANCIAL_AMOUNT"], ["walk-away number is 2.75", "2.75", "FINANCIAL_AMOUNT"], ["IMO 9321483", "9321483", "TAX_OR_GOV_ID"],
    ["jane [at] example [dot] com", "example", "CONTACT_INFO"], ["call (512) 555-0148", "0148", "CONTACT_INFO"], ["+49 30 5550 1234", "5550", "CONTACT_INFO"], ["1184 Alder Creek Road, Apt 6, Austin, TX 78745", "78745", "CONTACT_INFO"], ["State Bar No. 24099817", "24099817", "COUNSEL_INFO"]] as const) { const r = await run(`note: ${t}`); assert.equal(r.risk_level, "TOKENIZED", `${t} ${codes(r).join()}`); safe(r, secret); assert.ok(r.entity_counts[cls], `${t}: ${JSON.stringify(r.entity_counts)}`); }
  const json = { fee: 450, client: "jane roe", matter_id: "x9", items: [{ total_amount: 12.5, count: 3, at: "2026-12-31" }], id: 123456789012 }, red = make(), r = await red.redact({ payload: json }); assert.deepEqual(r.sanitized_payload, { fee: "[AMOUNT_01]", client: "[CLIENT_01]", matter_id: "[MATTER_01]", items: [{ total_amount: "[AMOUNT_02]", count: 3, at: "2026-12-31" }], id: "[GOV_ID_01]" });
  assert.equal((await run("The hearing is on 2026-12-31, 03/04/2026 or March 3, 2026, in 30 days.")).risk_level, "CLEAR");
});

test("traps: clause wording, whole, in part and unlisted", async () => {
  for (const t of ["the supplier SHALL keep all kiln  temperatures secret for nine years after delivery", "says 'keep all kiln temperatures secret for nine years' there", "keep all kiln,\ntemperatures secret for nine years"]) { const r = await run(`What does this mean: ${t}?`); safe(r, "kiln", "nine years"); assert.equal(r.entity_counts.CONFIDENTIAL_CLAUSE, 1, t); }
  const legal = await run("Explain this. Notwithstanding anything herein, the parties shall keep the sugar ratio of the recipe secret at all times. Thanks."); assert.equal(legal.sanitized_payload, "Explain this. [CLAUSE_01] Thanks."); safe(await run("Explain [EXCERPT]short secret recipe[/EXCERPT] now"), "recipe");
  const red = make(), inside = "Explain. Quintanar shall indemnify the other side notwithstanding any limit of $5,000 in the earlier draft.", r = await red.redact({ payload: inside }); safe(r, "Quintanar", "5,000"); assert.equal(red.rehydrate(r.sanitized_payload as string).text, inside);
});

test("attachments: text is redacted, anything else is blocked", async () => {
  const ok = await run("Summarize.", {}, { attachments: [{ name: "Quintanar memo.txt", bytes: bytes("Quintanar fell. Call Okafor.") }] }); assert.deepEqual(ok.sanitized_attachments, [{ name: "attachment-1.txt", text: "[CLIENT_01] fell. Call [NAME_01]." }]);
  for (const a of [{ name: "a.pdf", bytes: bytes("%PDF-1.7") }, { name: "a.txt", bytes: bytes("%PDF-1.7") }, { name: "a.txt", bytes: new Uint8Array([255, 254, 0]) }, { name: "a.docx", bytes: bytes("PK") }, { name: "noext", bytes: bytes("hi") }]) blocked(await run("Summarize.", {}, { attachments: [a] }), "RAW_ATTACHMENT");
  blocked(await run("Summarize.", {}, { attachments: [{ name: "work product.txt", bytes: bytes("hi") }] }), "PRIVILEGE_MARKER"); blocked(await run(`Read data:application/pdf;base64,JVBERi0xLjcK`), "ENCODED_CONTENT"); blocked(await run({ file: Buffer.from("%PDF-1.7 something").toString("base64") }), "ENCODED_CONTENT");
});

test("privilege-redaction-gate and automation-payload-guard as hooks", async () => {
  const gate = (status: string, t: string | null) => ({ process: async () => ({ status, text: t }) }), file = { attachments: [{ name: "a.pdf", bytes: bytes("%PDF") }] }, red = make({}, { gate: gate("PASS", "[CLIENT_01] met Okafor.") }), r = await red.redact({ payload: "About Quintanar:", ...file });
  assert.equal(r.sanitized_attachments[0]!.text, "[GATE_CLIENT_01] met [NAME_01]."); assert.equal(red.rehydrate("[GATE_CLIENT_01] and [CLIENT_01]").text, "[CLIENT_01] and Quintanar");
  for (const g of [gate("HOLD_FOR_HUMAN_REVIEW", null), gate("PASS", null), { process: async () => { throw new Error("x"); } }]) blocked(await make({}, { gate: g }).redact({ payload: "x", ...file }), "GATE_NOT_PASSED");
  let seen: unknown; const ok = await make({}, { guard: async (p) => { seen = p; return { status: "PASS", payload: p }; } }).redact({ payload: { q: "Quintanar" } }); assert.deepEqual(seen, { q: "[CLIENT_01]" }); assert.equal(ok.risk_level, "TOKENIZED");
  for (const guard of [async () => ({ status: "QUARANTINED" }), async () => ({ status: "PASS", payload: { q: "Quintanar" } }), async () => { throw new Error("x"); }]) blocked(await make({}, { guard }).redact({ payload: { q: "Quintanar" } }), "GUARD_NOT_PASSED");
  assert.deepEqual(fromGuard({ status: "PASS", payload: { a: 1 } }), { a: 1 }); assert.throws(() => fromGuard({ status: "BLOCKED" })); assert.throws(() => fromGuard({ status: "PASS" }));
});

test("an override opens one payload, one run and one kind of block, and leaves a receipt", async () => {
  const payload = "WORK PRODUCT\nQuintanar fell.", first = await run(payload); blocked(first, "PRIVILEGE_MARKER"); const q = first.override_request!, sign = (o: object = {}, q2 = q) => signOverride(q2, { approver_id: "partner-1", privateKey: KEY.privateKey, hours: 2, reason: "Client agreed", now: NOW, ...o }), override = sign();
  const r = await run(payload, {}, { override }); assert.equal(r.risk_level, "TOKENIZED"); assert.equal(r.sanitized_payload, "WORK PRODUCT\n[CLIENT_01] fell."); assert.deepEqual(r.receipt.override, { approver_id: "partner-1", allows: ["PRIVILEGE_MARKER"], signed_at: "2026-12-31T12:00:00.000Z", expires_at: "2026-12-31T14:00:00.000Z" });
  for (const [p, o] of [[`${payload} More.`, override], [payload, sign({ privateKey: OTHER.privateKey })], [payload, sign({ approver_id: "stranger" })], [payload, sign({ now: NOW - 3 * 3_600_000 })], [payload, sign({ now: NOW + 3_600_000 })], [payload, { ...override, claims: { ...override.claims, allows: ["PRIVILEGE_MARKER", "RAW_ATTACHMENT"] } }], [payload, sign({ hours: 100 }, { ...q, max_hours: 999 })], [payload, { yes: true }], [payload, true]] as [string, unknown][]) blocked(await run(p, {}, { override: o }), "OVERRIDE_INVALID");
  blocked(await make({}, { run_id: "run-2" }).redact({ payload, override }), "OVERRIDE_INVALID"); blocked(await run(payload, {}, { override, channel: "outreach" }), "OVERRIDE_INVALID"); blocked(await run(payload, { keep: ["Anything"] }, { override }), "OVERRIDE_INVALID"); assert.throws(() => sign({ hours: 25 }), /at most 24/);
  const raw = { attachments: [{ name: "a.pdf", bytes: bytes("%PDF-1.7") }] }, a = await run("Summarize.", {}, raw), b = await run("Summarize.", {}, { ...raw, override: sign({}, a.override_request!) }); assert.deepEqual(b.released_attachments, [0]); assert.equal(b.risk_level, "TOKENIZED"); // never CLEAR
  assert.equal((await run("WORK PRODUCT [CLIENT_01]")).override_request, null); assert.equal((await run("WORK PRODUCT", { approvers: {} })).override_request, null);
});

test("outreach is stripped for good", async () => {
  const red = make(), r = await red.redact({ payload: "Hi Tom Okafor, we won $5,000 for Marisol Quintanar.", channel: "outreach", mode: "tokenize" }); assert.equal(r.sanitized_payload, "Hi [REDACTED], we won [REDACTED] for [REDACTED]."); assert.equal(r.redaction_map_ref, null); assert.equal(r.receipt.mode, "strip"); assert.equal(red.rehydrate("[CLIENT_01]").restored, 0);
});

test("no policy, a bad one or an odd payload: blocked", async () => {
  for (const policy of [undefined, null]) blocked(await new MatterRedactor({ policy }).redact({ payload: "hi" }), "POLICY_MISSING"); for (const c of [{ clients: [] }, { clients: undefined }, { kepe: [] }, { matter_patterns: ["abc"] }]) blocked(await run("hi", c), "POLICY_INVALID");
  const deep: Json[] = []; let d = deep; for (let i = 0; i < 99; i++) { const n: Json[] = []; d.push(n); d = n; } for (const p of [undefined, NaN, 2 ** 60, new Date(), new Map(), () => 1, deep, "\uE000", { a: undefined }]) blocked(await run(p as never), "INPUT_INVALID"); blocked(await run("a ".repeat(110_000)), "INPUT_TOO_LARGE"); assert.throws(() => make({}, { run_id: "a b" }));
  const red = make(); await red.redact({ payload: "WORK PRODUCT Okafor" }); assert.equal(red.rehydrate("[NAME_01]").restored, 0); assert.equal((await red.redact({ payload: "We met Ade." })).sanitized_payload, "We met [NAME_01]."); // a blocked payload leaves no trace
});

test("command line: an approver signs, and only then the text leaves", () => {
  const dir = mkdtempSync(join(BASE, "sign-")), cli = (...a: string[]): { code: number | null; raw: string } => { const r = spawnSync(process.execPath, [join(ROOT, "dist/src/cli.js"), ...a], { cwd: dir, encoding: "utf8" }); return { code: r.status, raw: r.stdout + r.stderr }; };
  const made = cli("keygen", "--key", "k.pem"); assert.equal(made.code, 0); assert.equal(statSync(join(dir, "k.pem")).mode & 0o77, 0); assert.doesNotMatch(made.raw, /PRIVATE/); assert.equal(cli("keygen", "--key", "k.pem").code, 1); // never overwrites a key
  writeFileSync(join(dir, "matter-policy.json"), JSON.stringify({ ...POLICY, approvers: { "partner-1": (JSON.parse(made.raw) as { public_key: string }).public_key } })); writeFileSync(join(dir, "p.txt"), "WORK PRODUCT\nQuintanar fell.");
  const ask = ["--input", "p.txt", "--run-id", "r7"]; assert.equal(cli(...ask, "--request-out", "q.json").code, 1); const sign = (reason: string, hours: string): { code: number | null; raw: string } => cli("sign", "--request", "q.json", "--key", "k.pem", "--approver", "partner-1", "--hours", hours, "--reason", reason, "--out", "o.json");
  assert.match(sign("ok", "2").raw, /at least 3 characters/); assert.match(sign("Client agreed", "99").raw, /at most 24/); assert.equal(sign("Client agreed", "2").code, 0);
  assert.equal(cli(...ask, "--override", "o.json", "--audit", "a.jsonl", "--out", "safe.txt").code, 0); assert.equal(readFileSync(join(dir, "safe.txt"), "utf8"), "WORK PRODUCT\n[CLIENT_01] fell."); assert.match(readFileSync(join(dir, "a.jsonl"), "utf8"), /"approver_id":"partner-1","allows":\["PRIVILEGE_MARKER"\]/);
});

test("command line: smoke check, no secrets in any output, rehydration without a saved map", () => {
  const dir = mkdtempSync(join(BASE, "cli-")); cpSync(join(ROOT, "examples"), dir, { recursive: true }); const cli = (...a: string[]): { code: number | null; raw: string; out: Result } => { const r = spawnSync(process.execPath, [join(ROOT, "dist/src/cli.js"), ...a, "--json"], { cwd: dir, encoding: "utf8" }); return { code: r.status, raw: r.stdout + r.stderr, out: (r.stdout.startsWith("{") ? JSON.parse(r.stdout) : null) as Result }; };
  const a = cli("--input", "prompt.txt", "--audit", "audit.jsonl", "--out", "safe.txt"); assert.equal(a.code, 0); assert.equal(a.out.risk_level, "TOKENIZED"); const secrets = /quintanar|bluewater|achebe|7789|85,000|kiln/i; assert.doesNotMatch(a.raw + readFileSync(join(dir, "audit.jsonl"), "utf8") + readFileSync(join(dir, "safe.txt"), "utf8"), secrets);
  writeFileSync(join(dir, "reply.txt"), "Dear [CLIENT_01], [PARTY_A] must answer."); const back = ["rehydrate", "--input", "prompt.txt", "--reply", "reply.txt", "--out", "final.txt", "--expect"], h = a.out.receipt.output_sha256!; assert.equal(cli(...back, "0".repeat(64)).code, 1); assert.ok(!existsSync(join(dir, "final.txt")));
  const done = cli(...back, h); assert.equal(done.code, 0); assert.doesNotMatch(done.raw, secrets); assert.equal(readFileSync(join(dir, "final.txt"), "utf8"), "Dear Marisol Quintanar, Bluewater Tile LLC must answer."); assert.equal(statSync(join(dir, "final.txt")).mode & 0o77, 0); assert.ok(!readdirSync(dir).some((f) => /vault|map/.test(f)));
  const b = cli("--input", "prompt-privileged.txt", "--out", "no.txt"); assert.equal(b.code, 1); assert.equal(b.out.risk_level, "BLOCKED"); assert.ok(!existsSync(join(dir, "no.txt"))); writeFileSync(join(dir, "Quintanar.pdf"), "%PDF"); const pdf = cli("--input", "Quintanar.pdf"); assert.equal(pdf.code, 1); assert.doesNotMatch(pdf.raw, secrets);
  for (const bad of ['{"a":"Quintanar","a":1}', "{Quintanar", '{"a":12345678901234567890}']) { writeFileSync(join(dir, "x.json"), bad); const r = cli("--input", "x.json"); assert.equal(r.code, 1); assert.doesNotMatch(r.raw, secrets); }
  rmSync(join(dir, "matter-policy.json")); assert.equal(cli("--input", "prompt.txt").out.reasons[0]!.code, "POLICY_MISSING"); assert.equal(cli("--input", "gone.txt").code, 1); assert.equal(cli("--nope").code, 1);
});
