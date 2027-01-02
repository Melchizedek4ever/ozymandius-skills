// Turns an export into entries. A row that cannot be read with certainty stops the run: a skipped row is a hidden difference.
import { fits, parseAmount, placesOf, ReconcileError } from "./money.js";
import type { Config, Source } from "./schemas.js";

export type Side = "left" | "right";
export interface Entry { side: Side; id: string; row: number | null; date: string; currency: string; amount: bigint; fee: bigint | null; reference: string | null; pending: boolean }
export interface Read { entries: Entry[]; left_out: number }

export function decode(bytes: Uint8Array, what: string): string {
  try { const t = new TextDecoder("utf-8", { fatal: true }).decode(bytes); if (!t.includes("\0")) return t; } catch { /* below */ }
  throw new ReconcileError("FILE_UNREADABLE", `${what} is not plain UTF-8 text.`);
}
/** Strict CSV. Each row comes with the line it starts on. */
export function parseCsv(text: string, sep: string, what: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [], bad = (line: number): never => { throw new ReconcileError("FILE_UNREADABLE", `${what}, line ${line}: the quotes do not fit.`); };
  let cells: string[] = [], cell = "", state: "start" | "plain" | "quoted" | "closed" = "start", line = 1, from = 1;
  const t = text.replace(/\r\n?/g, "\n"), endCell = (): void => { cells.push(cell); cell = ""; state = "start"; }, endRow = (): void => { endCell(); if (cells.some((c) => c.trim())) rows.push({ line: from, cells }); cells = []; };
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (state === "quoted") { if (c === '"') { if (t[i + 1] === '"') { cell += c; i++; } else state = "closed"; } else { cell += c; if (c === "\n") line++; } }
    else if (c === sep) endCell();
    else if (c === "\n") { endRow(); from = ++line; }
    else if (state === "closed") bad(line);
    else if (c === '"') { if (state !== "start") bad(line); state = "quoted"; }
    else { cell += c; state = "plain"; }
  }
  if ((state as string) === "quoted") bad(from);
  if (cell || cells.length) endRow();
  return rows;
}
const DATES = { "YYYY-MM-DD": [/^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}.*)?$/, 1, 2, 3], "DD/MM/YYYY": [/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, 3, 2, 1], "MM/DD/YYYY": [/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, 3, 1, 2], "DD.MM.YYYY": [/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/, 3, 2, 1] } as const;
export function parseDate(raw: string, format: keyof typeof DATES): string | null {
  const [re, y, m, d] = DATES[format], hit = re.exec(raw.trim()); if (!hit) return null;
  const iso = `${hit[y]}-${hit[m]!.padStart(2, "0")}-${hit[d]!.padStart(2, "0")}`, t = Date.parse(`${iso}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(iso) ? iso : null;
}

export function readSource(bytes: Uint8Array, s: Source, side: Side, c: Config): Read {
  const rows = parseCsv(decode(bytes, s.name).replace(/^\uFEFF/, ""), s.delimiter, s.name), stop = (code: string, line: number, why: string): never => { throw new ReconcileError(code, `${s.name}, line ${line}: ${why}`); };
  const at = rows.findIndex((r) => r.line === s.header_row), head = rows[at]; if (!head) throw new ReconcileError("COLUMN_MISSING", `${s.name} has no header on line ${s.header_row}.`);
  const names = head.cells.map((x) => x.trim());
  const col = (name: string): number => { const n = names.filter((x) => x === name).length; if (n !== 1) throw new ReconcileError("COLUMN_MISSING", `${s.name} has ${n} columns named "${name}". It must have one.`); return names.indexOf(name); };
  const k = s.columns, iId = k.id === null ? null : col(k.id), iDate = col(k.date), iAmount = typeof k.amount === "string" ? [col(k.amount)] : [col(k.amount.out), col(k.amount.in)], iFee = k.fee === undefined ? null : col(k.fee);
  const iCur = "column" in s.currency ? col(s.currency.column) : null, iRef = s.reference ? col(s.reference.column) : null, states = s.states.map((x) => ({ ...x, at: col(x.column) }));
  const entries: Entry[] = []; let left_out = 0;
  for (const { line, cells } of rows.slice(at + 1)) {
    if (cells.length !== names.length) stop("ROW_UNREADABLE", line, `it has ${cells.length} cells and the header has ${names.length}.`);
    const cell = (i: number): string => cells[i]!.trim(); let pending = false, out = false;
    for (const x of states) { const v = cell(x.at); if (x.leave_out.includes(v)) out = true; else if (x.pending.includes(v)) pending = true; else if (!x.count.includes(v)) stop("STATE_UNKNOWN", line, `the value "${v.slice(0, 60)}" in ${x.column} is not in the settings.`); }
    if (out) { left_out++; continue; }
    const money = (i: number): bigint => parseAmount(cell(i), s.decimal) ?? stop("AMOUNT_UNREADABLE", line, `"${cell(i).slice(0, 40)}" in ${names[i]} is not an amount with "${s.decimal}" as decimal sign.`);
    const currency = iCur === null ? (s.currency as { fixed: string }).fixed : cell(iCur).toUpperCase(); if (!/^[A-Z][A-Z0-9]{2,9}$/.test(currency)) stop("CURRENCY_UNREADABLE", line, "the currency is not a code.");
    let amount: bigint;
    if (iAmount.length === 1) amount = money(iAmount[0]!);
    else {
      const [o, n] = iAmount.map((i) => cell(i) === "" ? null : money(i)) as [bigint | null, bigint | null];
      if ((o === null && n === null) || (o ?? 0n) < 0n || (n ?? 0n) < 0n || (o && n)) stop("AMOUNT_UNREADABLE", line, "it needs one amount, either out or in, without a sign.");
      amount = (n ?? 0n) - (o ?? 0n);
    }
    const fee = iFee === null || cell(iFee) === "" ? null : money(iFee), date = parseDate(cell(iDate), s.date_format) ?? stop("DATE_UNREADABLE", line, `"${cell(iDate).slice(0, 40)}" is not a date as ${s.date_format}.`);
    if (!fits(amount, placesOf(currency, c.precision)) || (fee !== null && !fits(fee, placesOf(currency, c.precision)))) stop("AMOUNT_UNREADABLE", line, `the amount has more decimal places than ${currency} allows. Check the decimal sign.`);
    if (Date.parse(date) > Date.parse(c.as_of) + 86_400_000) stop("DATE_IN_FUTURE", line, "it is dated after the reconciliation.");
    const id = iId === null ? `${c.run_id}:row-${line}` : cell(iId) || stop("ID_MISSING", line, "it has no id."); if (id.length > 300) stop("ID_MISSING", line, "the id is too long.");
    let reference = iRef === null ? null : cell(iRef) || null; const start = s.reference?.starts_with?.toLowerCase();
    if (reference && start) { const words = new Set(reference.split(/[\s,;:/|()]+/).filter((w) => w.toLowerCase().startsWith(start)).map((w) => w.replace(/\.+$/, ""))); reference = words.size === 1 ? [...words][0]! : null; }
    if (reference && reference.length > 300) stop("ROW_UNREADABLE", line, "the reference is too long.");
    entries.push({ side, id, row: line, date, currency, amount: s.flip_sign ? -amount : amount, fee, reference, pending });
  }
  return { entries, left_out };
}
