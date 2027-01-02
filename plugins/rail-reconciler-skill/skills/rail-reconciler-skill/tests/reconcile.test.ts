import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseAmount, parseCsv, parseDate, reconcile, ReconcileError, type Result, type Run, sha256, show, verify, write } from "../src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../.."), NOW = Date.parse("2027-01-02T00:00:00Z");
const BASE = mkdtempSync(join(tmpdir(), "recon-test-")); after(() => rmSync(BASE, { recursive: true, force: true }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Row = [id: string, date: string, amount: string, ref?: string, currency?: string, state?: string];

/** Two simple files with the same columns. */
class Case {
  readonly dir = mkdtempSync(join(BASE, "case-")); config: Any; n = 0;
  constructor(left: Row[], right: Row[], change: (c: Any) => void = () => {}) {
    const source = (name: string): Any => ({ name, rail: "bank", path: `${name}.csv`, delimiter: ",", decimal: ".", date_format: "YYYY-MM-DD", columns: { id: "id", date: "date", amount: "amount" }, currency: { column: "currency" }, reference: { column: "ref" }, flip_sign: false, states: [{ column: "state", count: ["ok"], pending: ["wait"], leave_out: ["failed"] }], balances: null });
    this.config = { schema: "rail-reconciler/config@1.0.0", run_id: "run-1", as_of: "2026-12-31T18:00:00Z", left: source("ledger"), right: source("bank"), same_amount: { days: 3, use: "suggest" }, previous: null };
    this.rows("ledger", left); this.rows("bank", right); change(this.config);
  }
  put(f: string, t: string | object): void { writeFileSync(join(this.dir, f), typeof t === "string" ? t : JSON.stringify(t)); }
  rows(f: string, rows: Row[]): void { this.put(`${f}.csv`, ["id,date,amount,ref,currency,state", ...rows.map(([id, date, amount, ref = "", currency = "EUR", state = "ok"]) => [id, date, `"${amount}"`, ref, currency, state].join(","))].join("\n") + "\n"); }
  get path(): string { return join(this.dir, "settings.json"); }
  async run(): Promise<Run> { this.put("settings.json", this.config); return reconcile(this.path, NOW); }
  async stops(code: string): Promise<void> { await assert.rejects(this.run(), (e) => e instanceof ReconcileError && e.code === code || assert.fail(`${code} expected, got ${String((e as ReconcileError).code)} ${String(e)}`)); }
}
const D = "2026-12-30", states = (r: Result): string[] => r.lines.map((l) => `${l.state}:${l.left.map((e) => e.id).join("+")}|${l.right.map((e) => e.id).join("+")}`).sort(), hints = (r: Result): string => r.lines.flatMap((l) => l.hints).join(" ");

test("equal references and amounts reconcile, one to one and many to one, the same way every time", async () => {
  const c = new Case([["a", D, "10.00", "R1"], ["b", D, "5.25", "B7"], ["c", D, "-1.25", "b7"]], [["x", D, "4.00", "B7"], ["y", D, "10", "R1"]]), r = await c.run();
  assert.equal(r.result.status, "RECONCILED"); assert.deepEqual(states(r.result), ["MATCHED:a|y", "MATCHED:b+c|x"]); assert.equal(r.receipt!.status, "RECONCILED"); assert.deepEqual(r.receipt!.lines.map((l) => l.variance), ["0.00", "0.00"]);
  assert.deepEqual([...(await c.run()).files], [...r.files]); assert.equal(r.result.receipt_sha256, sha256(r.files.get("receipt.json")!));
});

test("every difference stays open, also when two of them cancel out", async () => {
  const r = (await new Case([["a", D, "10.00", "R1"], ["b", D, "20.00", "R2"]], [["x", D, "10.01", "R1"], ["y", D, "19.99", "R2"]]).run()).result;
  assert.equal(r.status, "VARIANCE"); assert.equal(r.totals[0]!.difference, "0.00"); assert.equal(r.totals[0]!.open_lines, 2); assert.deepEqual(r.lines.map((l) => l.variance), ["-0.01", "0.01"]);
  const one = (await new Case([["a", D, "10.00", "R1"]], []).run()); assert.equal(one.result.status, "VARIANCE"); assert.equal(one.receipt!.lines[0]!.right, null); assert.equal(one.receipt!.lines[0]!.variance, null);
});

test("doubtful matches are suggested, never made alone", async () => {
  const c = new Case([["a", "2026-12-28", "10.00"]], [["x", D, "10.00"]]); let r = (await c.run()).result; assert.deepEqual(states(r), ["UNMATCHED:a|", "UNMATCHED:|x"]); assert.match(hints(r), /Possible match: x/);
  c.config.same_amount.use = "accept"; r = (await c.run()).result; assert.deepEqual(states(r), ["MATCHED:a|x"]); assert.match(r.notes.join(), /without a shared reference/);
  c.config.same_amount.days = 1; assert.equal((await c.run()).result.lines.length, 2);
  const accept = (x: Any): void => { x.same_amount.use = "accept"; };
  for (const right of [[["x", D, "10.00"], ["y", D, "10.00"]], [["x", D, "10.00"], ["y", "2026-12-29", "10.00"]]] as Row[][]) { const two = (await new Case([["a", D, "10.00"]], right, accept).run()).result; assert.equal(two.lines.length, 3); assert.doesNotMatch(hints(two), /Possible/); }
  assert.equal((await new Case([["a", D, "10.00"], ["b", D, "10.00"]], [["x", D, "10.00"]], accept).run()).result.lines.length, 3);
  assert.equal((await new Case([["a", D, "10.00", "R1"]], [["x", D, "10.00", "R2"]], accept).run()).result.lines.length, 2); // two references that differ
  const many = (await new Case([["a", D, "1", "R"], ["b", D, "2", "R"]], [["x", D, "2", "R"], ["y", D, "1", "R"]], accept).run()).result; assert.equal(many.lines.length, 4); assert.match(hints(many), /2 left and 2 right/);
});

test("hints name the likely cause", async () => {
  const fee = new Case([], []); fee.put("ledger.csv", "id,date,amount,ref,currency,state,fee\na,2026-12-30,10.00,R,EUR,ok,0.30\n"); fee.config.left.columns.fee = "fee"; fee.rows("bank", [["x", D, "9.70", "R"]]); assert.match(hints((await fee.run()).result), /equals the fees/);
  assert.match(hints((await new Case([["a", D, "10", "R"]], [["x", D, "-10", "R"]]).run()).result), /opposite signs/); assert.match(hints((await new Case([["a", D, "10", "R"]], [["x", D, "10", "R"], ["y", D, "10", "R"]]).run()).result), /duplicate/);
  const fx = (await new Case([["a", D, "10", "R"]], [["x", D, "10", "R", "USD"]]).run()).result; assert.equal(fx.status, "VARIANCE"); assert.equal(fx.lines.length, 2); assert.match(hints(fx), /in USD.*in EUR/);
});

test("pending money does not count, failed rows are counted out loud, unknown states stop the run", async () => {
  const r = (await new Case([["a", D, "10", "R"], ["f", D, "99", "F", "EUR", "failed"]], [["x", D, "10", "R", "EUR", "wait"]]).run()).result; assert.deepEqual(states(r), ["UNMATCHED:a|", "UNMATCHED:|x"]); assert.match(hints(r), /still pending.*Still pending/); assert.match(r.notes.join(), /1 rows were left out/);
  const part = (await new Case([["a", D, "10", "R"], ["b", D, "5", "R", "EUR", "wait"]], [["x", D, "10", "R"]]).run()).result; assert.equal(part.lines.length, 3);
  await new Case([["a", D, "10", "R", "EUR", "reversed"]], []).stops("STATE_UNKNOWN");
});

test("balances prove that no row is missing", async () => {
  const c = new Case([["a", D, "10", "R"]], [["x", D, "10", "R"]]); c.config.right.balances = { EUR: { opening: "5", closing: "15" } }; const ok = (await c.run()).result; assert.deepEqual(ok.balances.map((b) => b.state), ["NOT_PROVEN", "PROVEN"]); assert.match(ok.notes.join(), /missing rows would not be noticed/);
  c.config.right.balances.EUR.closing = "16"; const bad = await c.run(); assert.equal(bad.result.status, "INCOMPLETE"); assert.equal(bad.receipt!.status, "INCOMPLETE"); assert.equal(bad.result.balances[1]!.off_by, "1.00");
  c.config.right.balances = { EUR: { opening: "5", closing: "15" }, USD: { opening: "0", closing: "3" } }; assert.equal((await c.run()).result.status, "INCOMPLETE");
  const flip = new Case([["a", D, "10", "R"]], [["x", D, "-10", "R"]]); flip.config.right.flip_sign = true; flip.config.right.balances = { EUR: { opening: "0", closing: "-10" } }; assert.equal((await flip.run()).result.status, "RECONCILED");
});

test("a person's match counts, with the name on it, and cannot bend the figures", async () => {
  const c = new Case([["a", D, "10"], ["b", D, "5"]], [["x", D, "15"]]), m = { left: ["a", "b"], right: ["x"], by: "controller-1", reason: "One deposit" }; c.config.confirmed = [m]; const r = await c.run(); assert.equal(r.result.status, "RECONCILED"); assert.match(r.receipt!.lines[0]!.note!, /controller-1: One deposit/);
  c.config.confirmed = [{ ...m, left: ["a"] }]; assert.equal((await c.run()).result.status, "VARIANCE");
  for (const bad of [[{ ...m, left: ["zz"] }], [{ ...m, left: ["a", "a"] }], [m, { ...m, left: ["b"] }]]) { c.config.confirmed = bad; await c.stops("CONFIRMED_INVALID"); }
  c.rows("bank", [["x", D, "15", "", "USD"]]); c.config.confirmed = [m]; await c.stops("CONFIRMED_INVALID");
});

test("open items move on to the next run once", async () => {
  const first = new Case([["a", "2026-12-20", "10", "R"], ["p", D, "7", "P", "EUR", "wait"]], []), files = (await first.run()).files, next = new Case([["p", D, "7", "P"]], [["x", D, "10", "R"], ["y", D, "7", "P"]], (c) => { c.run_id = "run-2"; c.previous = { path: "open.json" }; });
  next.put("open.json", files.get("open-items.json")!); next.config.left.balances = { EUR: { opening: "0", closing: "7" } }; const r = (await next.run()).result; assert.equal(r.status, "RECONCILED"); assert.deepEqual(states(r), ["MATCHED:a|x", "MATCHED:p|y"]); assert.equal(r.sources[0]!.carried_in, 1); assert.equal(r.balances[0]!.state, "PROVEN");
  next.rows("ledger", [["a", D, "10", "R"]]); await next.stops("ID_USED_TWICE"); next.rows("ledger", []); next.config.left.name = "other"; await next.stops("PREVIOUS_INVALID");
});

test("anything unreadable stops the run", async () => {
  for (const [amount, code] of [["1.234", "AMOUNT_UNREADABLE"], ["12,34", "AMOUNT_UNREADABLE"], ["EUR 5", "AMOUNT_UNREADABLE"], ["", "AMOUNT_UNREADABLE"], ["1e3", "AMOUNT_UNREADABLE"]] as const) await new Case([["a", D, amount]], []).stops(code);
  await new Case([["a", "2026-02-30", "1"]], []).stops("DATE_UNREADABLE"); await new Case([["a", "2027-02-01", "1"]], []).stops("DATE_IN_FUTURE"); await new Case([["a", D, "1"], ["a", D, "1"]], []).stops("ID_USED_TWICE"); await new Case([["", D, "1"]], []).stops("ID_MISSING"); await new Case([["a", D, "1", "", "€"]], []).stops("CURRENCY_UNREADABLE"); await new Case([], []).stops("SAME_FILE");
  const c = new Case([["a", D, "1"]], []); c.put("ledger.csv", "id,date,amount,ref,currency,state\na,2026-12-30,1,,EUR\n"); await c.stops("ROW_UNREADABLE"); c.put("ledger.csv", 'id,date\n"a'); await c.stops("FILE_UNREADABLE"); c.put("ledger.csv", "id,id,date,amount,ref,currency,state\n"); await c.stops("COLUMN_MISSING"); writeFileSync(join(c.dir, "ledger.csv"), Buffer.from([0xff, 0xfe, 0x41])); await c.stops("FILE_UNREADABLE");
  const d = new Case([["a", D, "1"]], []); d.config.tolerance = "0.05"; await d.stops("CONFIG_INVALID"); delete d.config.tolerance; d.config.left.sha256 = "0".repeat(64); await d.stops("CHECKSUM_MISMATCH"); delete d.config.left.sha256; d.config.as_of = "2028-01-01T00:00:00Z"; await d.stops("DATE_IN_FUTURE");
  d.config.as_of = "2026-12-31T18:00:00Z"; symlinkSync("/etc/hosts", join(d.dir, "link.csv")); for (const p of ["../x", "/etc/hosts", "link.csv"]) { d.config.left.path = p; await d.stops("PATH_NOT_ALLOWED"); }
});

test("amounts, dates and tables are read exactly", () => {
  const a = (s: string, d: "." | "," = "."): string | null => { const n = parseAmount(s, d); return n === null ? null : show(n, 12); };
  assert.deepEqual(["1,234.50", "(5)", "5-", "\u22125", "+5", "99999999999999999999.01", "0.000000000001", "1'000"].map((s) => a(s)), ["1234.50", "-5.00", "-5.00", "-5.00", "5.00", "99999999999999999999.01", "0.000000000001", "1000.00"]); assert.deepEqual(["1.234,50", "1 234,5", "-0,10"].map((s) => a(s, ",")), ["1234.50", "1234.50", "-0.10"]);
  assert.deepEqual(["1,23.4", "1,234,56", "--5", "-(5)", "1.2.3", "0.0000000000001", "1,234 567"].map((s) => a(s)), Array(7).fill(null)); assert.equal(show(5n * 10n ** 12n, 0), "5"); assert.equal(parseDate("03/04/2026", "DD/MM/YYYY"), "2026-04-03"); assert.equal(parseDate("03/04/26", "DD/MM/YYYY"), null);
  assert.deepEqual(parseCsv('a,b\r\n"x ""y""\n1",2\n\n3,', ",", "f"), [{ line: 1, cells: ["a", "b"] }, { line: 2, cells: ['x "y"\n1', "2"] }, { line: 5, cells: ["3", ""] }]);
});

test("money in and out in two columns, and references inside a bank text", async () => {
  const c = new Case([["a", D, "-5", "po_1"], ["b", D, "7", "po_2"]], []); c.put("bank.csv", "Bank\n\nDay;Text;Out;In\n30.12.2026;SEPA, PAYOUT PO_1.;5,00;\n30.12.2026;po_2 po_3;;7,00\n"); Object.assign(c.config.right, { delimiter: ";", header_row: 3, decimal: ",", date_format: "DD.MM.YYYY", columns: { id: null, date: "Day", amount: { out: "Out", in: "In" } }, currency: { fixed: "EUR" }, reference: { column: "Text", starts_with: "po_" }, states: [] });
  const r = (await c.run()).result; assert.deepEqual(states(r), ["MATCHED:a|run-1:row-4", "UNMATCHED:b|", "UNMATCHED:|run-1:row-5"]); // two references in one text are not a reference
  c.put("bank.csv", "Bank\n\nDay;Text;Out;In\n30.12.2026;x;5,00;7,00\n"); await c.stops("AMOUNT_UNREADABLE");
});

test("stablecoins keep their own code and places and never pass as dollars", async () => {
  const c = new Case([["a", D, "10.000001", "0xAB", "USDC"]], [["x", D, "10.000001", "0xab", "USDC"]]), r = await c.run(); assert.equal(r.result.status, "RECONCILED"); assert.equal(r.receipt, null); assert.ok(!r.files.has("receipt.json")); assert.match(r.result.notes.join(), /three-letter/);
  c.rows("bank", [["x", D, "10.00", "0xab", "USD"]]); assert.equal((await c.run()).result.lines.length, 2); c.config.precision = { USDC: 2 }; await c.stops("AMOUNT_UNREADABLE");
});

test("a finished folder is whole, is never overwritten and can be checked", async () => {
  const c = new Case([["a|b", D, "10", "[x](http://evil.example)"]], [["x", D, "9", "[x](http://evil.example)"]]), r = await c.run(), out = join(c.dir, "out"); await write(r, out); await assert.rejects(write(r, out), /exists/); assert.ok(!readdirSync(c.dir).some((f) => f.includes("partial"))); assert.match(readFileSync(join(out, "RECONCILIATION.md"), "utf8"), /a\\\|b/);
  assert.equal((await verify(c.path, out)).status, "VERIFIED"); const f = join(out, "receipt.json"), was = readFileSync(f, "utf8"); writeFileSync(f, was.replace("VARIANCE", "RECONCILED")); writeFileSync(join(out, "extra"), ""); assert.deepEqual((await verify(c.path, out)).problems.map((p) => p.code), ["FILE_NOT_EXPECTED", "FILE_DIFFERS"]);
  rmSync(f); rmSync(join(out, "extra")); assert.deepEqual((await verify(c.path, out)).problems.map((p) => p.code), ["FILE_MISSING"]); writeFileSync(f, was); c.rows("bank", [["x", D, "10", "q"]]); assert.equal((await verify(c.path, out)).status, "VERIFICATION_FAILED");
});

test("command line on the example: open lines, exit codes, nothing written when blocked", () => {
  const dir = mkdtempSync(join(BASE, "cli-")); cpSync(join(ROOT, "examples"), dir, { recursive: true }); const run = (...args: string[]): { code: number | null; out: Any } => { const r = spawnSync(process.execPath, [join(ROOT, "dist/src/cli.js"), ...args, "--json"], { cwd: dir, encoding: "utf8" }); return { code: r.status, out: JSON.parse(r.stdout) }; };
  const a = run("--config", "settings.json", "--out", "out"); assert.equal(a.code, 2); assert.equal(a.out.status, "VARIANCE"); assert.equal(a.out.matched_lines, 1); assert.equal(a.out.open_lines, 3); assert.equal(run("verify", "--config", "settings.json", "--out", "out").code, 0); assert.equal(run("--config", "settings.json", "--out", "out").code, 1);
  rmSync(join(dir, "bank.csv")); const b = run("--config", "settings.json", "--out", "two"); assert.equal(b.code, 1); assert.equal(b.out.status, "RECONCILIATION_BLOCKED"); assert.equal(b.out.error.code, "FILE_MISSING"); assert.ok(!existsSync(join(dir, "two"))); assert.equal(run("--nope").code, 1);
});
