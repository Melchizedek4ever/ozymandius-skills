import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkReceipt, type DraftInput, draftHash, guardedSender, receiptSchema, registryHash, type Result, type VerifyOptions, verifyOutbound } from "../src/verifier.js";

const root = fileURLToPath(new URL("../../", import.meta.url)), file = (p: string): string => join(root, p), NOW = Date.parse("2026-12-31T12:00:00Z");
// The tests break the registry in ways its type does not allow.
type Loose = any;
const REG = JSON.parse(readFileSync(file("examples/registry.json"), "utf8")) as Loose, GOOD = JSON.parse(readFileSync(file("examples/draft-good.json"), "utf8")) as DraftInput & { body: string; to: string[] };
const change = (f: (r: Loose) => void): Loose => { const r = structuredClone(REG); f(r); return r; };
const run = (body: string, x: Partial<DraftInput> = {}, o: Partial<VerifyOptions> = {}): Promise<Result> => verifyOutbound({ schema: "outbound-claims/draft@1.0.0", channel: "email", body, ...x }, { registry: REG, now: () => NOW, ...o });
const why = (r: Result): string[] => [...r.issues.map((i) => i.code), ...r.claims.flatMap((c) => c.reason ? [c.reason] : [])];
/** Each text must end in this disposition, with this reason among the reasons. */
async function all(want: Result["disposition"], rows: readonly (readonly [string, string?])[], x: Partial<DraftInput> = {}): Promise<void> { for (const [text, reason] of rows) { const r = await run(text, x); assert.equal(r.disposition, want, `${text} -> ${why(r).join()}`); if (reason) assert.ok(why(r).includes(reason), `${text} -> ${why(r).join()}`); } }

test("a grounded cold email is approved, with a receipt for exactly this draft", async () => {
  const r = await verifyOutbound(GOOD, { registry: REG, pin: registryHash(REG), now: () => NOW }); assert.equal(r.disposition, "APPROVED", why(r).join()); receiptSchema.parse(r.receipt);
  assert.equal(r.receipt.draft_sha256, draftHash(GOOD)); assert.equal(r.receipt.registry_pinned, true); assert.deepEqual(r.receipt.evidence_ids, ["cs-northwind", "rates-2026", "spec-4"]); assert.equal(Date.parse(r.receipt.valid_until!) - NOW, 86_400_000);
  for (const c of r.claims) assert.equal(c.status, "GROUNDED"); assert.ok(r.claims.every((c) => c.evidence_id));
});

test("made-up ROI: a wrong, unowned, stronger, reversed or misplaced figure is not grounded", () => all("NEEDS_CITATION_REWRITE", [
  ["Northwind cut invoice errors by 45%.", "FIGURE_DIFFERS"], ["We cut invoice errors by 40%.", "NOT_ATTRIBUTED"], ["Our customers cut invoice errors by 40%.", "NOT_ATTRIBUTED"], ["Initech cut invoice errors by 40%.", "UNKNOWN_NAME"], ["Northwind cut churn by 40%.", "WRONG_SUBJECT"],
  ["Northwind cut invoice errors by over 40%.", "STRONGER_THAN_EVIDENCE"], ["Northwind cut invoice errors by 40%+.", "STRONGER_THAN_EVIDENCE"], ["You'll cut invoice errors by 40%, just like Northwind.", "STRONGER_THAN_EVIDENCE"], ["Northwind cut all invoice errors.", "STRONGER_THAN_EVIDENCE"], ["Northwind increased invoice errors by 40%.", "OPPOSITE_DIRECTION"], ["Northwind did not cut invoice errors by 40%.", "OPPOSITE_DIRECTION"],
  ["Northwind cut invoice errors by 40% in 9 days.", "FIGURE_DIFFERS"], ["Northwind saves 12 hours per day on approvals.", "TERMS_DIFFER"], ["Want to cut invoice errors by 40%?", "NOT_ATTRIBUTED"], ["Save $2M with us.", "NO_EVIDENCE"], ["Teams double their output with us.", "NO_EVIDENCE"], ["73% of finance teams still key invoices by hand.", "NO_EVIDENCE"], ["Like Northwind, you could save 12 hours per week on approvals.", "STRONGER_THAN_EVIDENCE"], ["Northwind Freight cut invoice errors by 40% in 90 days and fired its auditors.", "NOT_IN_EVIDENCE"], ["Northwind Freight cut invoice errors by 40% in 90 days, every time.", "STRONGER_THAN_EVIDENCE"], ["a quarter of your spend is wasted", "NO_EVIDENCE"], ["One in three invoices is wrong.", "NO_EVIDENCE"], ["ROI of 3x", "NO_EVIDENCE"], ["Join 2,000+ teams", "NO_EVIDENCE"], ["Join thousands of teams", "NO_EVIDENCE"],
]));

test("a figure cannot hide in words, other digits, mark-up, attributes or invisible characters", () => all("NEEDS_CITATION_REWRITE", ["forty-five percent fewer invoice errors", "cut errors by ４５%", "cut errors by 4\u200b5%", "٤٥٪ fewer invoice errors", "cut errors by **4**5%", "cut errors by 4<b>5</b>%", '<img src="x.png" alt="Cut errors by 45%">', "cut errors by &#52;5&#37;", "cut errors by 45 per cent"].map((t) => [t] as const)));

test("the same fact in other words is still grounded", () => all("APPROVED", [["Northwind Freight cut invoice errors by 40% in 90 days."], ["At Northwind, invoice errors went down 40% in 90 days."], ["Northwind cut invoice errors by forty percent."], ["Northwind saves 12 hours a week on approvals."], ["Starter is $49/month."], ["Starter is **$49 per month**."], ["Starter is 49 dollars per month."], ["<p>Starter is <b>$49</b> a month.</p>"], ["We have been audited for SOC 2 Type II."], ["Support replies within four hours."], ["Ledgerline syncs with QuickBooks."], ["You can cancel any time."]]));

test("a customer without permission is never named, in any spelling, and never repeated", async () => {
  for (const t of ["Globex cut duplicate payments by 25%.", "GLOBEX2026 deck attached", "See https://x.example/globex-story", "G l o b e x is happy", "G.l.o.b.e.x", "Ｇｌｏｂｅｘ grew", "Gl\u200bobex grew", "Glo<b>bex</b> grew", "Glöbex grew", '<a href="https://x.example/globex">story</a>', "Project\nHeron is live"]) {
    const r = await run(t); assert.equal(r.disposition, "BLOCKED", t); const c = r.claims.find((x) => x.status === "FORBIDDEN_CLAIM"); assert.ok(c && c.text === null, t); assert.ok(["NAME_NOT_PERMITTED", "CONFIDENTIAL_NAME"].includes(c.reason!)); assert.doesNotMatch(JSON.stringify(r), /globex|heron is/i);
  }
  const r = await run("Globex cut duplicate payments by 25%."); const c = r.claims.find((x) => x.reason === "NAME_NOT_PERMITTED")!; assert.match(c.suggested_rewrite!, /a food wholesaler/); assert.equal((await run(c.suggested_rewrite!)).disposition, "APPROVED"); assert.deepEqual([c.span.start, c.span.end], [0, 6]);
});

test("unknown customers, praise and logos need evidence", () => all("NEEDS_CITATION_REWRITE", [["Trusted by Acme, Initech and Hooli.", "UNKNOWN_NAME"], ["trusted by acme and initech", "UNKNOWN_NAME"], ["Initech loves us.", "UNKNOWN_NAME"], ["Saw how the Initech project wrapped up.", "UNKNOWN_NAME"], ["Trusted by QuickBooks.", "NO_EVIDENCE"], ["QuickBooks uses Ledgerline.", "NO_EVIDENCE"], ["A client told us: \"This changed our whole month-end close.\"", "NO_EVIDENCE"], ["Customers are seeing huge wins.", "NO_EVIDENCE"], ["Northwind Freight fired its auditors.", "NOT_IN_EVIDENCE"], ["As seen in Forbes", "UNKNOWN_NAME"]]));

test("stale prices and wrong terms are caught, and the current price is offered", async () => {
  const r = await run("Starter is $39 per month."), c = r.claims.find((x) => x.reason === "EVIDENCE_EXPIRED")!; assert.equal(r.disposition, "NEEDS_CITATION_REWRITE"); assert.equal(c.class, "PRICING_OR_TERMS"); assert.equal(c.suggested_rewrite, "Starter is $49 per month."); assert.equal(c.rewrite_evidence_id, "rates-2026"); assert.equal("Starter is $39 per month.".slice(c.span.start, c.span.end), "$39 per month");
  await all("NEEDS_CITATION_REWRITE", [["Starter is $45 per month.", "FIGURE_DIFFERS"], ["Starter is $49.", "TERMS_DIFFER"], ["Starter is $49 per year.", "TERMS_DIFFER"], ["Starter is $49 per user per month.", "TERMS_DIFFER"], ["Starter is €49 per month.", "TERMS_DIFFER"], ["Pro is $49 per month.", "WRONG_SUBJECT"], ["Starter is $49 per month with unlimited users.", "NO_EVIDENCE"], ["Starter is free for 30 days.", "NO_EVIDENCE"], ["No setup fee.", "NO_EVIDENCE"], ["Get 20% off.", "NO_EVIDENCE"]]);
});

test("compliance: the framework, its type and the status word must all be approved", () => all("NEEDS_CITATION_REWRITE", [["We are SOC 2 certified.", "STATUS_WORD_NOT_APPROVED"], ["We are SOC 2 Type I audited.", "NO_EVIDENCE"], ["We are ISO 27001 certified.", "NO_EVIDENCE"], ["We are HIPAA compliant.", "NO_EVIDENCE"], ["soc2 certified", "STATUS_WORD_NOT_APPROVED"], ["hipaa", "NO_EVIDENCE"], ["Bank-grade encryption", "NO_EVIDENCE"], ["Our SOC 2 Type II report covers HIPAA.", "NO_EVIDENCE"], ["This is legally binding.", "NO_EVIDENCE"]]));

test("absolute guarantees stay forbidden, and no registry can approve them", async () => {
  await all("BLOCKED", ["Switching is zero risk.", "zero&nbsp;risk", "0% risk", "You won't get fined.", "z-e-r-o r-i-s-k", "A risk-free trial", "Guaranteed compliance", "Guaranteed results in a week.", "We guarantee it.", "It is 100% secure.", "You can’t lose.", "No legal risk for you.", "Fully compliant with GDPR", "You will never miss a payment again.", "It is audit-proof.", "ROI guaranteed"].map((t) => [t, "ABSOLUTE_GUARANTEE"] as const));
  const listed = /## Prohibited phrases([\s\S]*?)Close variants/.exec(readFileSync(file("SKILL.md"), "utf8"))![1]!.split("\n").filter((l) => l.startsWith("- ")).flatMap((l) => l.replace(/^.*?:\*\* /, "").replace(/\. \(.*$/, "").split(", ")); assert.ok(listed.length > 30); await all("BLOCKED", listed.map((t) => [`It is so: ${t}.`, "ABSOLUTE_GUARANTEE"] as const));
  const r = await run("Hi", {}, { registry: change((x) => { x.records[5].facts[0].wording = "Ledgerline is zero risk."; }) }); assert.deepEqual(why(r), ["REGISTRY_INVALID"]);
});

test("dates: a past deadline, old facts and pressure without evidence", async () => {
  await all("NEEDS_CITATION_REWRITE", [["Register by June 1, 2026.", "STALE_DATE"], ["As of March 2024 we lead.", "STALE_DATE"], ["Northwind cut invoice errors by 40% last year.", "NO_EVIDENCE"], ["Only 3 spots left.", "NO_EVIDENCE"], ["Offer ends Friday.", "NO_EVIDENCE"], ["Prices go up on Monday.", "NO_EVIDENCE"], ["Are you free on June 1, 2026?", "STALE_DATE"]]);
  await all("APPROVED", [["Are you free on January 14, 2027?"], ["Are you free Thursday at 3pm for a 20-minute call?"], ["Is this on your list for Q1 2027?"], ["© 2026 Ledgerline"]]);
});

test("claims about the product need a product fact, also without a figure", () => all("NEEDS_CITATION_REWRITE", ["Ledgerline syncs with Xero.", "Ledgerline always syncs with QuickBooks.", "Ledgerline checks invoices in real time.", "We save you time.", "We're the #1 choice for finance.", "Nobody else does this.", "Backups run hourly.", "- Hourly backups\n- Bank feeds", "You can export your data.", "Support replies within 1 hour.", "24/7 support", "99.9% uptime"].map((t) => [t] as const)));

test("ordinary sentences are left alone", () => all("APPROVED", [["Hi Dana,\n\nI noticed you run the finance team. Who checks your invoices today?\n\nIf that is you, I would like to show you how Ledgerline works.\n\nBest regards,\nAda Obi\nHead of Sales, Ledgerline"], ["Two things:\n1. Do you check invoices by hand?\n2. Who signs them off?"], ["I saw that you are hiring for accounts payable."], ["Your customers see your invoices."], ["Just following up on my last note."], ["Worth a quick chat?"]]));

test("no registry, a broken, expired, changed or contradictory one: blocked, whatever the draft says", async () => {
  const cases: [string, unknown, string?][] = [["REGISTRY_MISSING", null], ["REGISTRY_MISSING", undefined], ["REGISTRY_INVALID", {}], ["REGISTRY_INVALID", change((r) => { r.extra = 1; })], ["REGISTRY_INVALID", change((r) => { r.records[0].id = "spec-4"; })], ["REGISTRY_INVALID", change((r) => { r.records[1].facts[0].wording = "Globex cut duplicate payments by 25%."; })], ["REGISTRY_INVALID", change((r) => { r.records[0].facts[0].wording = "Invoice errors fell by 40%."; })], ["REGISTRY_INVALID", change((r) => { r.records[1].id = "cs-globex"; })], ["REGISTRY_EXPIRED", change((r) => { r.expires_on = "2026-12-30"; })], ["REGISTRY_PIN_MISMATCH", REG, "0".repeat(64)], ["REGISTRY_CONFLICT", change((r) => { r.records[2].valid_until = "2099-01-01"; })]];
  for (const [code, registry, pin] of cases) { const r = await verifyOutbound(GOOD, { registry, now: () => NOW, ...(pin ? { pin } : {}) }); assert.equal(r.disposition, "BLOCKED"); assert.deepEqual(why(r), [code]); assert.equal(r.receipt.valid_until, null); }
  const none = await run("Hi", {}, { registry: change((r) => { r.records = []; }) }); assert.notEqual(none.disposition, undefined); const gone = await verifyOutbound(GOOD, { registry: change((r) => { r.records = r.records.filter((x: Loose) => x.type !== "case_study"); }), now: () => NOW }); assert.notEqual(gone.disposition, "APPROVED");
});

test("evidence counts only while it is approved and in date", async () => {
  for (const [f, reason] of [[(r: Loose) => { r.status = "draft"; }, "EVIDENCE_NOT_APPROVED"], [(r: Loose) => { r.status = "revoked"; }, "EVIDENCE_NOT_APPROVED"], [(r: Loose) => { r.approved_on = "2027-06-01"; }, "EVIDENCE_NOT_APPROVED"], [(r: Loose) => { r.valid_until = "2026-12-30"; }, "EVIDENCE_EXPIRED"]] as const) { const r = await run("Northwind cut invoice errors by 40%.", {}, { registry: change((x) => f(x.records[0])) }); assert.equal(r.disposition, "NEEDS_CITATION_REWRITE"); assert.ok(why(r).includes(reason), why(r).join()); }
  const soon = await run("Northwind cut invoice errors by 40%.", {}, { registry: change((x) => { x.records[0].valid_until = "2026-12-31"; }) }); assert.equal(soon.receipt.valid_until, "2026-12-31T23:59:59.999Z");
});

test("every approved wording passes, so a suggested rewrite can be used as it is", async () => {
  for (const r of REG.records) if (r.valid_until > "2026-12-31") for (const f of r.facts) { const x = await run(f.wording); assert.equal(x.disposition, "APPROVED", `${f.wording} ${why(x).join()}`); }
});

test("a survey figure needs its source in the sentence, and is nobody's result", async () => {
  const stat = { id: "stat-1", type: "third_party_stat", status: "approved", approved_by: "Marketing", approved_on: "2026-05-01", valid_until: "2099-01-01", source: "survey.pdf, page 4", cite: ["Ledger Survey 2026"], facts: [{ wording: "In the Ledger Survey 2026, 61% of finance teams still typed invoices by hand.", about: ["typed invoices", "by hand"] }] }, registry = change((r) => { r.records.push(stat); }), ask = async (t: string): Promise<string> => { const r = await run(t, {}, { registry }); return `${r.disposition} ${why(r).join()}`; };
  assert.equal(await ask(stat.facts[0]!.wording), "APPROVED "); assert.match(await ask("The Ledger Survey 2026 says 61% of teams typed invoices by hand."), /^APPROVED/); assert.match(await ask("61% of finance teams still typed invoices by hand."), /NOT_ATTRIBUTED/); assert.match(await ask("The Ledger Survey 2026 says 71% of teams typed invoices by hand."), /FIGURE_DIFFERS/); assert.match(await ask("The Ledger Survey 2026 says 61% of all teams typed invoices by hand."), /STRONGER_THAN_EVIDENCE/); assert.match(await ask("Northwind, as in the Ledger Survey 2026: 61% typed invoices by hand."), /NOT_ATTRIBUTED/);
  assert.match(await ask("Northwind gets support replies within 4 hours."), /NOT_ATTRIBUTED/);
});

test("the registry explains which record is wrong", async () => {
  const bad = async (f: (r: Loose) => void, say: RegExp): Promise<void> => { const r = await run("Hi", {}, { registry: change(f) }); assert.deepEqual(why(r), ["REGISTRY_INVALID"]); assert.match(r.issues[0]!.detail!, say); };
  await bad((r) => { r.records[1].facts[0].wording = "Globex, a food wholesaler, cut duplicate payments by 25%."; }, /may not be named/); await bad((r) => { r.records[0].approved_on = "2099-12-30"; }, /approved after/); await bad((r) => { r.records[4].facts[0].wording = "We were audited."; }, /name the attestation/); await bad((r) => { r.records[3].facts[0].wording = "Starter is good."; }, /no price/); await bad((r) => { r.records[0].facts[0].wording = "Northwind cut invoice errors by 4,0%."; }, /cannot be read/);
  await bad((r) => { r.records.push({ ...r.records[5], id: "s", type: "third_party_stat", cite: ["Other"] }); }, /name its source/); await bad((r) => { r.records[1].id = "cs-globex"; }, /id holds a name/); await bad((r) => { r.records[0].id = "spec-4"; }, /used twice/);
});

test("contact and channel rules for a cold email", async () => {
  const cold = async (f: (d: Loose) => void, registry: unknown = REG): Promise<string[]> => { const d = structuredClone(GOOD) as Loose; f(d); const r = await verifyOutbound(d, { registry, now: () => NOW }); assert.ok(r.disposition === "BLOCKED" || !why(r).length, why(r).join()); return why(r); };
  assert.deepEqual(await cold((d) => { d.body = d.body.replace(/Not for you.*/, ""); }), ["OPT_OUT_MISSING"]); assert.deepEqual(await cold((d) => { d.body = d.body.replace(/Not for you.*/, "You can unsubscribe."); delete d.headers; }), ["OPT_OUT_INVALID"]); assert.deepEqual(await cold((d) => { d.body = d.body.replace(/Not for you.*/, "Reply STOP to opt out."); delete d.headers; }), []);
  assert.deepEqual(await cold((d) => { d.headers["List-Unsubscribe"] = "https://ledgerline.example/stop"; }), ["OPT_OUT_INVALID", "OPT_OUT_INVALID"]); assert.deepEqual(await cold((d) => { d.headers["List-Unsubscribe-Post"] = "yes"; }), ["OPT_OUT_INVALID"]);
  assert.deepEqual(await cold((d) => { d.body = d.body.replace("12 Harbor Road, Austin, TX 78701", ""); }), ["POSTAL_ADDRESS_MISSING"]); assert.deepEqual(await cold((d) => { d.from = "ada@other.example"; }), ["SENDER_NOT_APPROVED"]); assert.deepEqual(await cold((d) => { d.to = ["Sam@OptedOut.example"]; }), ["RECIPIENT_OPTED_OUT"]);
});

test("personal data, matter tokens and open placeholders stop any channel and are not repeated", async () => {
  await all("BLOCKED", [["Write to jane.roe@gmail.com", "PERSONAL_DATA"], ["Write to jane.roe [at] gmail [dot] com", "PERSONAL_DATA"], ["Her SSN is 512-44-7789", "PERSONAL_DATA"], ["Card 4111 1111 1111 1111", "PERSONAL_DATA"], ["Call +1 512 555 0148", "PERSONAL_DATA"], ["Pay GB82 WEST 1234 5698 7654 32", "PERSONAL_DATA"], ["About [CLIENT_01]", "MATTER_TOKEN"], ["About [REDACTED]", "MATTER_TOKEN"], ["About LL 2026 118", "MATTER_TOKEN"], ["Hi {{first_name}}, a question.", "PLACEHOLDER_LEFT"], ["Hi [Name], a question.", "PLACEHOLDER_LEFT"], ["You save XX% here", "PLACEHOLDER_LEFT"], ["TODO add proof", "PLACEHOLDER_LEFT"]], { channel: "proposal" });
  const r = await run("We know jane.roe@gmail.com and 512-44-7789 and LL-2026-118 well."); assert.doesNotMatch(JSON.stringify(r), /jane|7789|2026-118/);
});

test("what cannot be read is not approved", async () => {
  await all("BLOCKED", [["Wir senken Ihre Fehler und das ist sicher fur Sie.", "LANGUAGE_NOT_SUPPORTED"], ["Hello there.\n\nNuestro software reduce los errores de su empresa.", "LANGUAGE_NOT_SUPPORTED"], ["Наш сервис помогает", "LANGUAGE_NOT_SUPPORTED"], ["Nоrthwind grew", "MIXED_ALPHABETS"], ["<script>x()</script>Hello there", "HTML_NOT_PLAIN"], ["<!-- x -->Hello", "HTML_NOT_PLAIN"], [" ", "DRAFT_EMPTY"], ["word ".repeat(1200), "DRAFT_INVALID"]]);
  for (const bad of [null, "text", {}, { ...GOOD, channel: "fax" }, { ...GOOD, note: "x" }, { ...GOOD, body: 5 }]) assert.deepEqual(why(await verifyOutbound(bad, { registry: REG, now: () => NOW })), ["DRAFT_INVALID"]); assert.deepEqual(why(await run("Hi", {}, { now: () => NaN })), ["INTERNAL_ERROR"]);
});

test("the two redaction tools are asked, and a hit, an error or an odd answer blocks", async () => {
  const pass = { process: async (b: Uint8Array) => ({ status: "PASS", text: new TextDecoder().decode(b).replace("Dana", "[PERSON_01]") }) }, clear = { redact: async () => ({ risk_level: "TOKENIZED", entity_counts: { UNLISTED_NAME: 2, CLIENT_NAME: 0 }, reasons: [] }) };
  const ask = (o: Partial<VerifyOptions>): Promise<Result> => verifyOutbound(GOOD, { registry: REG, now: () => NOW, ...o }); const ok = await ask({ gate: pass, redactor: clear }); assert.equal(ok.disposition, "APPROVED", why(ok).join()); assert.deepEqual(ok.receipt.hooks, ["privilege-redaction-gate", "shadow-ai-matter-redactor"]);
  for (const g of [{ process: async () => ({ status: "HOLD", text: null }) }, { process: async () => ({ status: "PASS", text: "[CLIENT_01]" }) }, { process: async () => ({ status: "PASS", text: null }) }]) assert.deepEqual(why(await ask({ gate: g })), ["PRIVILEGE_GATE_HIT"]); assert.deepEqual(why(await ask({ gate: { process: async () => { throw new Error("down"); } } })), ["HOOK_FAILED"]);
  for (const a of [{ risk_level: "BLOCKED", entity_counts: {}, reasons: [{ code: "X" }] }, { risk_level: "TOKENIZED", entity_counts: { MATTER_ID: 1 }, reasons: [] }]) assert.deepEqual(why(await ask({ redactor: { redact: async () => a } })), ["MATTER_REDACTOR_HIT"]); assert.deepEqual(why(await ask({ redactor: { redact: async () => { throw new Error("down"); } } })), ["HOOK_FAILED"]);
});

test("a receipt fits one draft, one registry and a short time", async () => {
  const { receipt } = await verifyOutbound(GOOD, { registry: REG, now: () => NOW }), want = { registry_sha256: registryHash(REG), now: NOW + 1000 }; assert.deepEqual(checkReceipt(receipt, GOOD, want), { ok: true });
  const no = (r: unknown, d: DraftInput, w = want): string => { const x = checkReceipt(r, d, w); return x.ok ? "ok" : x.problem; };
  assert.equal(no(receipt, { ...GOOD, body: `${GOOD.body} ` }), "DRAFT_CHANGED"); assert.equal(no(receipt, { ...GOOD, to: ["x@y.example"] }), "DRAFT_CHANGED"); assert.equal(no(receipt, { ...GOOD, subject: "Other" }), "DRAFT_CHANGED"); assert.equal(no(receipt, GOOD, { ...want, registry_sha256: "0".repeat(64) }), "REGISTRY_CHANGED"); assert.equal(no(receipt, GOOD, { ...want, now: NOW + 86_400_000 }), "RECEIPT_EXPIRED"); assert.equal(no({}, GOOD), "RECEIPT_INVALID"); assert.equal(no({ ...receipt, disposition: "BLOCKED" }, GOOD), "NOT_APPROVED");
  const { to: _, ...open } = GOOD, r2 = await verifyOutbound(open, { registry: REG, now: () => NOW }); assert.equal(no(r2.receipt, open as DraftInput), "RECIPIENTS_NOT_CHECKED");
});

test("the guarded sender checks again at the last moment", async () => {
  class NotApplied extends Error {} let sent = 0, registry: unknown = REG; const s = guardedSender({ get registry() { return registry; }, pin: registryHash(REG), now: () => NOW, NotApplied, send: async (d) => { assert.deepEqual(d, GOOD); sent++; return "id-1"; } }), call = (draft: unknown, sha: string) => ({ args: { draft, draft_sha256: sha } as never, idempotency_key: "k1" }), sha = draftHash(GOOD), sig = new AbortController().signal;
  const p = await s.preview(call(GOOD, sha)); assert.deepEqual((await s.execute(call(GOOD, sha), sig)).after, p.after); assert.equal(sent, 1);
  await assert.rejects(s.preview(call({ ...GOOD, body: "We are zero risk." }, sha))); await assert.rejects(s.execute(call({ ...GOOD, body: `${GOOD.body}\nHi` }, sha), sig), NotApplied); registry = change((r) => { r.registry_id = "other"; }); await assert.rejects(s.execute(call(GOOD, sha), sig), NotApplied); assert.equal(sent, 1);
});

test("a long draft takes little time", async () => {
  for (const s of ["Northwind cut invoice errors by 40% in 90 days. ", "a ", "9", "9 ", "\"", "<a ", "Initech ", "zero ", "one hundred ", "a.b@", "[", "{{", "&#", "1,", "A. ", "G l ", "\n", "we ", "- "]) { const t = performance.now(); await run(s.repeat(Math.ceil(200_000 / s.length)).slice(0, 200_000)); assert.ok(performance.now() - t < 10_000, `${JSON.stringify(s)} took ${Math.round(performance.now() - t)} ms`); }
});

test("the command line: exit codes, JSON, pin and receipt", () => {
  const dir = mkdtempSync(join(tmpdir(), "claims-")), cli = (...a: string[]) => { const r = spawnSync(process.execPath, [file("dist/src/cli.js"), ...a], { encoding: "utf8", cwd: dir }); return { code: r.status, out: r.stdout, err: r.stderr }; }, reg = file("examples/registry.json"), put = (n: string, t: string): string => { writeFileSync(join(dir, n), t); return join(dir, n); };
  try {
    const pin = cli("pin", "--registry", reg).out.trim(); assert.equal(pin, registryHash(REG)); const ok = cli("--draft", file("examples/draft-good.json"), "--registry", reg, "--pin", pin, "--receipt", "r.json", "--json"); assert.equal(ok.code, 0, ok.out); assert.equal(JSON.parse(ok.out).disposition, "APPROVED"); assert.equal(JSON.parse(readFileSync(join(dir, "r.json"), "utf8")).registry_pinned, true);
    assert.equal(cli("--draft", file("examples/draft-risky.txt"), "--registry", reg, "--json").code, 1); assert.equal(cli("--draft", put("a.txt", "We cut errors by 73%."), "--registry", reg, "--channel", "proposal").code, 2);
    for (const a of [[], ["--registry", join(dir, "none.json")], ["--registry", put("bad.json", "{")], ["--registry", put("twice.json", '{"a":1,"a":2}')]]) { const r = cli("--draft", file("examples/draft-good.json"), "--json", ...a); assert.equal(r.code, 1); assert.match(r.out, /REGISTRY_(?:MISSING|INVALID)/); }
    for (const a of [["--draft", "none.txt"], ["--draft"], [], ["--what"], ["--draft", reg, "--pin", "x"], ["--draft", file("examples/draft-good.json"), "--registry", reg, "--receipt", "r.json"]]) { const r = cli(...a, "--json"); assert.equal(r.code, 1); assert.equal(JSON.parse(r.out).disposition, "BLOCKED"); }
  } finally { rmSync(dir, { recursive: true }); }
});

test("works with the three real skills when they are next to this one", async (t) => {
  const at = (n: string, f: string): string => file(`../../../${n}/skills/${n}/dist/src/${f}`), paths = [at("write-authority-firewall", "firewall.js"), at("privilege-redaction-gate", "redact.js"), at("shadow-ai-matter-redactor", "redactor.js")]; if (!paths.every(existsSync)) return t.skip("not built here");
  const [fw, pg, mr] = await Promise.all(paths.map((p) => import(pathToFileURL(p).href))) as [Loose, Loose, Loose];
  const gate = (): Loose => new pg.PrivilegeGate({ mode: "balanced" }), redactor = (): Loose => new mr.MatterRedactor({ policy: { schema: "shadow-ai/matter-policy@1.0.0", clients: ["Marisol Quintanar"], counterparties: [], counsel: [] } });
  const ok = await verifyOutbound(GOOD, { registry: REG, now: () => NOW, gate: gate(), redactor: redactor() }); assert.equal(ok.disposition, "APPROVED", JSON.stringify(ok.issues));
  for (const text of ["our client Marisol Quintanar won in matter no. HL-2026-118.", "Hello, this is about Marisol Quintanar."]) { const leak = await run(text, {}, { redactor: redactor() }); assert.equal(leak.disposition, "BLOCKED"); assert.ok(why(leak).includes("MATTER_REDACTOR_HIT"), why(leak).join()); }
  assert.ok(why(await run("our client Marisol Quintanar won in matter no. HL-2026-118.", {}, { gate: gate() })).includes("PRIVILEGE_GATE_HIT"));
  let sent = 0; const policy = { version: 1, policy_id: "send", default: "DENY", actors: { "sdr-bot": { roles: ["sales"] } }, approvers: {}, rules: [{ id: "send", tool: "email", actions: ["send_email"], roles: ["sales"], tier: "LOW_RISK_WRITE", resource: { type: "campaign", ids: ["*"] }, allowed_args: ["draft_sha256", "draft.schema", "draft.channel", "draft.subject", "draft.preheader", "draft.body", "draft.from", "draft.to.*", "draft.recipient_names.*", "draft.headers.*"], limits: { per_run: 5, per_actor: { count: 50, window_seconds: 3600 } } }] };
  const email = guardedSender({ registry: REG, pin: registryHash(REG), now: () => NOW, gate: gate(), redactor: redactor(), NotApplied: fw.NotApplied, send: async () => { sent++; return { id: "m-1" }; } }), deps = { policy, adapters: { email }, store: new fw.MemoryStore(), audit: new fw.AuditLog(new fw.MemorySink()), now: () => NOW };
  const go = (draft: DraftInput, key: string, sha = draftHash(draft)): Promise<Loose> => fw.executeWithFirewall({ schema_version: 1, proposal_id: key, run_id: "r1", actor_id: "sdr-bot", tool: "email", action: "send_email", resource: { type: "campaign", id: "q1" }, args: { draft, draft_sha256: sha }, idempotency_key: key }, deps, { actor_id: "sdr-bot", run_id: "r1" });
  const done = await go(GOOD, "mail-00001"); assert.equal(done.status, "EXECUTED", done.reasons.join()); assert.equal(sent, 1); const again = await go(GOOD, "mail-00001"); assert.equal(again.status, "ALREADY_EXECUTED");
  for (const [d, sha] of [[{ ...GOOD, body: `${GOOD.body}\nSwitching is zero risk.` }], [{ ...GOOD, body: `${GOOD.body}\nSee you.` }, draftHash(GOOD)]] as [DraftInput, string?][]) { const r = await go(d, `mail-x${sha ? 1 : 2}000`, sha); assert.equal(r.status, "HOLD_FOR_HUMAN_REVIEW"); assert.ok(r.reasons.includes("PREVIEW_FAILED"), r.reasons.join()); } assert.equal(sent, 1);
});
