// One run: read both sides, prove they are complete, match, and write a receipt. It never changes a source or posts an entry.
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Line, match } from "./match.js";
import { fits, parseAmount, placesOf, ReconcileError, sha256, show } from "./money.js";
import { decode, type Entry, type Read, readSource, type Side } from "./readers.js";
import { type Config, configSchema, ENGINE, openSchema, type OpenItems, type Receipt, receiptSchema } from "./schemas.js";

const MAX = 100 * 1024 * 1024, SIDES = ["left", "right"] as const;
export type Status = "RECONCILED" | "VARIANCE" | "INCOMPLETE" | "RECONCILIATION_BLOCKED";
export interface Shown { id: string; row: number | null; date: string; amount: string; reference: string | null; pending: boolean }
export interface ShownLine { id: string; state: "MATCHED" | "VARIANCE" | "UNMATCHED"; method: string; currency: string; left: Shown[]; right: Shown[]; variance: string | null; hints: string[] }
export interface Result {
  schema: "rail-reconciler/result@1.0.0"; engine: string; run_id: string; as_of: string; status: Exclude<Status, "RECONCILIATION_BLOCKED">;
  config_sha256: string; previous_sha256: string | null; receipt_sha256: string | null;
  sources: { side: Side; name: string; rail: string; sha256: string; entries: number; carried_in: number; pending: number; left_out: number }[];
  /** PROVEN: opening balance and rows give the closing balance. */
  balances: { side: Side; currency: string; state: "PROVEN" | "DIFFERENT" | "NOT_PROVEN"; off_by: string | null }[];
  totals: { currency: string; left: string; right: string; difference: string; open_lines: number }[];
  lines: ShownLine[]; notes: string[];
}
export interface Run { result: Result; receipt: Receipt | null; files: Map<string, string> }

const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const fit = <T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } } }, bytes: Uint8Array, code: string, what: string): T => {
  let raw: unknown; try { raw = JSON.parse(decode(bytes, what)); } catch { throw new ReconcileError(code, `${what} is not valid JSON.`); }
  const r = schema.safeParse(raw); if (r.success) return r.data;
  throw new ReconcileError(code, `${what} do not fit: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; ")}.`);
};
async function load(root: string, f: { path: string; sha256?: string | undefined }): Promise<Uint8Array> {
  const no = (): never => { throw new ReconcileError("PATH_NOT_ALLOWED", "Files must be inside the folder of the settings."); };
  if (isAbsolute(f.path) || f.path.includes("\\") || f.path.split("/").includes("..")) no();
  let real: string; try { real = await realpath(join(root, f.path)); } catch { throw new ReconcileError("FILE_MISSING", `${f.path} is not there.`); }
  const rel = relative(root, real); if (isAbsolute(rel) || rel.split(sep)[0] === "..") no();
  const s = await stat(real); if (!s.isFile()) throw new ReconcileError("FILE_MISSING", `${f.path} is not a file.`); if (s.size > MAX) throw new ReconcileError("FILE_TOO_LARGE", "The limit is 100 MB for a file.");
  const b = new Uint8Array(await readFile(real)); if (f.sha256 && sha256(b) !== f.sha256) throw new ReconcileError("CHECKSUM_MISMATCH", `${f.path} is not the file the settings describe.`);
  return b;
}

export async function reconcile(configPath: string, now = Date.now()): Promise<Run> {
  let bytes: Uint8Array, root: string; try { bytes = new Uint8Array(await readFile(configPath)); root = await realpath(dirname(resolve(configPath))); } catch { throw new ReconcileError("FILE_MISSING", "The settings cannot be read."); }
  const c = fit(configSchema, bytes, "CONFIG_INVALID", "The settings"); if (Date.parse(c.as_of) > now + 60_000) throw new ReconcileError("DATE_IN_FUTURE", "as_of is in the future.");
  const raw = { left: await load(root, c.left), right: await load(root, c.right) }, hash = { left: sha256(raw.left), right: sha256(raw.right) };
  if (hash.left === hash.right) throw new ReconcileError("SAME_FILE", "Both sides are the same file. That proves nothing.");
  const before = c.previous ? await load(root, c.previous) : null, old = before ? fit(openSchema, before, "PREVIOUS_INVALID", "The open items") : null;
  const text = (n: bigint, currency: string): string => show(n, placesOf(currency, c.precision));

  const read = { left: readSource(raw.left, c.left, "left", c), right: readSource(raw.right, c.right, "right", c) }, all: Record<Side, Entry[]> = { left: [], right: [] }, carried = { left: 0, right: 0 };
  const balances: Result["balances"] = [], notes: string[] = [];
  for (const side of SIDES) {
    const s = c[side], ids = new Set<string>(), fresh = (read[side] as Read).entries;
    for (const e of fresh) { if (ids.has(e.id)) throw new ReconcileError("ID_USED_TWICE", `${s.name}, line ${e.row}: the id ${e.id.slice(0, 80)} is in the file twice. Check for a double export.`); ids.add(e.id); }
    if (old && old[side].name !== s.name) throw new ReconcileError("PREVIOUS_INVALID", `The open items on the ${side} are from ${old[side].name}, not from ${s.name}.`);
    const from = (old?.[side].entries ?? []).filter((e) => { if (!ids.has(e.id)) return true; if (e.pending) return false; throw new ReconcileError("ID_USED_TWICE", `${s.name}: ${e.id.slice(0, 80)} is an old open item and is in the new file too.`); }).map((e): Entry => {
      const amount = parseAmount(e.amount, ".")!; if (!fits(amount, placesOf(e.currency, c.precision))) throw new ReconcileError("PREVIOUS_INVALID", `${e.id} has too many decimal places for ${e.currency}.`);
      return { ...e, side, row: null, amount, fee: e.fee === null ? null : parseAmount(e.fee, ".") };
    });
    if (new Set(from.map((e) => e.id)).size !== from.length) throw new ReconcileError("PREVIOUS_INVALID", "The open items use an id twice.");
    all[side] = [...from, ...fresh]; carried[side] = from.length;
    const sums = new Map<string, bigint>(); for (const e of fresh) if (!e.pending) sums.set(e.currency, (sums.get(e.currency) ?? 0n) + e.amount);
    for (const currency of [...new Set([...sums.keys(), ...Object.keys(s.balances ?? {})])].sort()) {
      const b = s.balances && Object.hasOwn(s.balances, currency) ? s.balances[currency]! : null; if (!b) { balances.push({ side, currency, state: "NOT_PROVEN", off_by: null }); continue; }
      // Balances are written as the source prints them, so the sign is turned back.
      const moved = (sums.get(currency) ?? 0n) * (s.flip_sign ? -1n : 1n), off = parseAmount(b.closing, ".")! - parseAmount(b.opening, ".")! - moved; balances.push({ side, currency, state: off === 0n ? "PROVEN" : "DIFFERENT", off_by: off === 0n ? null : text(off, currency) });
    }
    if (s.columns.id === null) notes.push(`${s.name} has no id column, so a row exported twice cannot be told from two payments.`);
    if (read[side].left_out) notes.push(`${s.name}: ${read[side].left_out} rows were left out because of their state.`);
  }
  if (!all.left.length && !all.right.length) throw new ReconcileError("NOTHING_TO_RECONCILE", "Both sides are empty.");
  for (const b of balances) if (b.state !== "PROVEN") notes.push(b.state === "NOT_PROVEN" ? `${c[b.side].name}, ${b.currency}: no balances were given, so missing rows would not be noticed.` : `${c[b.side].name}, ${b.currency}: the rows do not lead from the opening to the closing balance. Off by ${b.off_by}.`);
  if (c.same_amount.use === "accept") notes.push("Entries with the same amount and close dates were accepted as matches without a shared reference.");

  const lines = match(all.left, all.right, c), isOpen = (l: Line): boolean => l.variance !== 0n;
  const status = balances.some((b) => b.state === "DIFFERENT") ? "INCOMPLETE" : lines.some(isOpen) ? "VARIANCE" : "RECONCILED", total = (e: readonly Entry[]): bigint => e.reduce((n, x) => n + x.amount, 0n);
  const shown = (e: Entry): Shown => ({ id: e.id, row: e.row, date: e.date, amount: text(e.amount, e.currency), reference: e.reference, pending: e.pending });
  const receipt = makeReceipt(c, status, lines, text, total); if (!receipt) notes.push("No receipt.json was written: its format takes only three-letter currency codes.");
  const receiptText = receipt ? json(receipt) : null, cut = (side: Side): Entry[] => lines.filter((l) => l.variance === null).flatMap((l) => l[side]);
  const totals = [...new Set(lines.map((l) => l.currency))].sort().map((currency) => { const mine = lines.filter((l) => l.currency === currency), l = total(mine.flatMap((x) => x.left)), r = total(mine.flatMap((x) => x.right)); return { currency, left: text(l, currency), right: text(r, currency), difference: text(l - r, currency), open_lines: mine.filter(isOpen).length }; });
  const result: Result = {
    schema: "rail-reconciler/result@1.0.0", engine: ENGINE, run_id: c.run_id, as_of: c.as_of, status, config_sha256: sha256(bytes), previous_sha256: before ? sha256(before) : null, receipt_sha256: receiptText ? sha256(receiptText) : null,
    sources: SIDES.map((side) => ({ side, name: c[side].name, rail: c[side].rail, sha256: hash[side], entries: all[side].length, carried_in: carried[side], pending: all[side].filter((e) => e.pending).length, left_out: read[side].left_out })), balances, totals,
    lines: lines.map((l) => ({ id: l.id, state: l.variance === null ? "UNMATCHED" : l.variance === 0n ? "MATCHED" : "VARIANCE", method: l.method, currency: l.currency, left: l.left.map(shown), right: l.right.map(shown), variance: l.variance === null ? null : text(l.variance, l.currency), hints: l.hints })), notes,
  };
  const keep = (side: Side): OpenItems["left"] => ({ name: c[side].name, entries: cut(side).map((e) => ({ id: e.id, date: e.date, currency: e.currency, amount: text(e.amount, e.currency), fee: e.fee === null ? null : text(e.fee, e.currency), reference: e.reference, pending: e.pending })) });
  const files = new Map<string, string>([["result.json", json(result)], ["RECONCILIATION.md", report(result)], ["open-items.json", json({ schema: "rail-reconciler/open-items@1.0.0", run_id: c.run_id, left: keep("left"), right: keep("right") } satisfies OpenItems)]]);
  if (receiptText) files.set("receipt.json", receiptText);
  return { result, receipt, files };
}

function makeReceipt(c: Config, status: Receipt["status"], lines: readonly Line[], text: (n: bigint, currency: string) => string, total: (e: readonly Entry[]) => bigint): Receipt | null {
  if (lines.some((l) => l.currency.length !== 3)) return null;
  const side = (s: Side, l: Line): { source: string; ref: string; amount: string } | null => { const e = l[s]; return e.length ? { source: c[s].name, ref: e.length === 1 ? e[0]!.id : `${e[0]!.reference ?? e[0]!.id} (${e.length} entries)`, amount: text(total(e), l.currency) } : null; };
  return receiptSchema.parse({ schema: "dealroom-packet/reconciliation@1.0.0", made_by: ENGINE, as_of: c.as_of, status, lines: lines.map((l) => ({ id: l.id, currency: l.currency, left: side("left", l), right: side("right", l), variance: l.variance === null ? null : text(l.variance, l.currency), note: l.hints.length ? l.hints.join(" ").slice(0, 500).trim() : null })) });
}

/** Names and references come from outside. They must stay text and never become a link, a heading or a table cell. */
const md = (s: string): string => s.replace(/\s+/g, " ").replace(/[\\`*_[\]<>#|!&~]/g, "\\$&");
const table = (head: string[], rows: string[][]): string => [head, head.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
const MANY = 500;
export function report(r: Result): string {
  const open = r.lines.filter((l) => l.state !== "MATCHED"), cell = (e: Shown[]): string => e.length === 0 ? "None" : e.length > 3 ? `${e.length} entries, ${md(e[0]!.reference ?? e[0]!.id)}` : e.map((x) => `${md(x.id)}, ${x.date}, ${x.amount}`).join("; "), by = (m: string): number => r.lines.filter((l) => l.state === "MATCHED" && l.method === m).length;
  return [
    `# Reconciliation ${md(r.run_id)}\n`, `**${r.status}** as of ${r.as_of}. ${md(r.sources[0]!.name)} (left) against ${md(r.sources[1]!.name)} (right).\n`,
    table(["Currency", "Left", "Right", "Difference", "Open lines"], r.totals.map((t) => [t.currency, t.left, t.right, t.difference, String(t.open_lines)])) + "\n",
    "A difference of zero does not mean that nothing is open: two errors can cancel out.\n",
    `## Open lines\n\n${open.length ? table(["Line", "State", "Currency", "Left", "Right", "Variance", "Hint"], open.slice(0, MANY).map((l) => [l.id, l.state, l.currency, cell(l.left), cell(l.right), l.variance ?? "No counterpart", md(l.hints.join(" ")) || "None"])) + (open.length > MANY ? `\n\n${open.length - MANY} more are in result.json.` : "") : "None."}\n`,
    `## Matched lines\n\nBy reference: ${by("reference")}. By a person: ${by("confirmed")}. By amount and date only: ${by("same_amount")}.\n`,
    `## Is each file complete?\n\n${r.balances.length ? table(["Side", "Currency", "Result", "Off by"], r.balances.map((b) => [b.side, b.currency, b.state, b.off_by ?? "-"])) : "No rows."}\n`,
    `## Notes\n\n${r.notes.length ? r.notes.map((n) => `- ${md(n)}`).join("\n") : "None."}\n`,
  ].join("\n");
}

/** Writes next to the target, then renames, so the folder is complete or not there. */
export async function write(run: Run, out: string): Promise<void> {
  const target = resolve(out); let there = true; try { await lstat(target); } catch { there = false; }
  if (there) throw new ReconcileError("OUTPUT_EXISTS", "The output folder exists already. Choose a new one.");
  await mkdir(dirname(target), { recursive: true }); const temp = await mkdtemp(join(dirname(target), `.${basename(target)}.partial-`));
  try { for (const [name, body] of run.files) await writeFile(join(temp, name), body, { flag: "wx" }); await rename(temp, target); } catch (e) { await rm(temp, { recursive: true, force: true }); throw e; }
}
/** Does the whole run again from the sources and compares every byte. */
export async function verify(configPath: string, out: string): Promise<{ status: "VERIFIED" | "VERIFICATION_FAILED"; problems: { code: string; subject: string }[] }> {
  const run = await reconcile(configPath), problems: { code: string; subject: string }[] = []; let names: string[];
  try { names = await readdir(out); } catch { throw new ReconcileError("FILE_MISSING", "The folder to check cannot be read."); }
  for (const n of names) if (!run.files.has(n)) problems.push({ code: "FILE_NOT_EXPECTED", subject: n });
  for (const [n, body] of run.files) { let b: Buffer | null = null; try { if ((await lstat(join(out, n))).isFile()) b = await readFile(join(out, n)); } catch { /* missing */ } if (!b) problems.push({ code: "FILE_MISSING", subject: n }); else if (!b.equals(Buffer.from(body))) problems.push({ code: "FILE_DIFFERS", subject: n }); }
  return { status: problems.length ? "VERIFICATION_FAILED" : "VERIFIED", problems };
}
