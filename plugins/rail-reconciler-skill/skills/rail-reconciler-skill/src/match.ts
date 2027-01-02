// Decides what belongs together. Certain matches are made, doubtful ones stay open with a hint for a person.
import { ReconcileError, sha256 } from "./money.js";
import type { Config } from "./schemas.js";
import type { Entry } from "./readers.js";

export type Method = "confirmed" | "reference" | "same_amount" | "none";
export interface Line { id: string; method: Method; currency: string; left: Entry[]; right: Entry[]; /** Left less right, or null if one side is missing. */ variance: bigint | null; hints: string[] }

const sum = (e: readonly Entry[]): bigint => e.reduce((n, x) => n + x.amount, 0n), fold = (s: string): string => s.normalize("NFC").toLowerCase();
const DAY = 86_400_000, dayOf = (e: Entry): number => Date.parse(e.date) / DAY;
function push<K, V>(m: Map<K, V[]>, k: K, v: V): void { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); }

export function match(left: readonly Entry[], right: readonly Entry[], c: Config): Line[] {
  const lines: Line[] = [], free = new Set<Entry>([...left, ...right]), hints = new Map<Entry, string[]>(), hint = (e: Entry, t: string): void => push(hints, e, t);
  const add = (method: Method, l: Entry[], r: Entry[], extra: string[] = []): void => {
    for (const e of [...l, ...r]) if (!free.delete(e)) throw new ReconcileError("INTERNAL_ERROR", "An entry was used twice.");
    const variance = l.length && r.length ? sum(l) - sum(r) : null, more = [...extra];
    if (variance) {
      const fees = (e: readonly Entry[]): bigint => e.reduce((n, x) => n + (x.fee ?? 0n), 0n), abs = variance < 0n ? -variance : variance;
      if (sum(l) === -sum(r)) more.push("Both sides show the same amount with opposite signs. Check flip_sign.");
      else if ([fees(l), fees(r)].some((f) => f !== 0n && (f === abs || -f === abs))) more.push("The difference equals the fees in the file.");
      else if (l.length + r.length === 3 && [...l, ...r].every((e) => e.amount === l[0]!.amount)) more.push("One side has this amount twice. Possible duplicate.");
    }
    lines.push({ id: `L-${sha256(JSON.stringify([l.map((e) => e.id), r.map((e) => e.id)])).slice(0, 16)}`, method, currency: (l[0] ?? r[0])!.currency, left: l, right: r, variance, hints: more });
  };

  // 1. What a person decided
  const byId = { left: new Map(left.map((e) => [e.id, e])), right: new Map(right.map((e) => [e.id, e])) };
  for (const m of c.confirmed) {
    const pick = (side: "left" | "right"): Entry[] => m[side].map((id) => { const e = byId[side].get(id); if (!e || e.pending || !free.has(e)) throw new ReconcileError("CONFIRMED_INVALID", `The confirmed match names ${id} on the ${side}, which is missing, pending or named twice.`); return e; });
    const l = pick("left"), r = pick("right");
    if (new Set([...l, ...r]).size !== l.length + r.length || new Set([...l, ...r].map((e) => e.currency)).size !== 1) throw new ReconcileError("CONFIRMED_INVALID", `The confirmed match with ${m.left[0]} names an entry twice or mixes currencies.`);
    add("confirmed", l, r, [`Matched by ${m.by}: ${m.reason}`]);
  }

  // 2. The same reference in the same currency: one to one, or many to one
  const groups = new Map<string, { left: Entry[]; right: Entry[]; waiting: Entry[] }>(), elsewhere = new Map<string, Set<string>>();
  for (const e of free) if (e.reference) {
    const r = fold(e.reference), key = `${e.currency} ${r}`; let g = groups.get(key); if (!g) groups.set(key, g = { left: [], right: [], waiting: [] });
    (e.pending ? g.waiting : g[e.side]).push(e); const at = `${e.side} ${r}`; if (!elsewhere.has(at)) elsewhere.set(at, new Set()); elsewhere.get(at)!.add(e.currency);
  }
  for (const g of groups.values()) {
    const all = [...g.left, ...g.right], other = g.waiting.length ? "An entry with this reference is still pending." : null;
    // With part of the group pending, a sum would compare different things.
    if (other) for (const e of all) hint(e, other);
    else if (g.left.length && g.right.length) { if (g.left.length === 1 || g.right.length === 1) add("reference", g.left, g.right); else for (const e of all) hint(e, `This reference is on ${g.left.length} left and ${g.right.length} right entries, so it is not clear which belong together.`); }
    else for (const e of all) { const seen = elsewhere.get(`${e.side === "left" ? "right" : "left"} ${fold(e.reference!)}`); if (seen) hint(e, `The other side has this reference in ${[...seen].sort().join(", ")}.`); }
  }

  // 3. The same amount within a few days, if there is exactly one candidate each way
  const slot = (e: Entry, d: number): string => `${e.side} ${e.currency} ${e.amount} ${d}`, slots = new Map<string, Entry[]>();
  for (const e of free) if (!e.pending) push(slots, slot(e, dayOf(e)), e);
  /** The only candidate, or null if there is none or more than one. */
  const only = (e: Entry): Entry | null => {
    let hit: Entry | null = null; const twin = { ...e, side: e.side === "left" ? "right" as const : "left" as const };
    for (let d = -c.same_amount.days; d <= c.same_amount.days; d++) { const s = slots.get(slot(twin, dayOf(e) + d)); if (!s) continue; if (hit || s.length > 1) return null; hit = s[0]!; }
    return hit;
  };
  const pairs = [...free].flatMap((e): [Entry, Entry][] => { if (e.side !== "left" || e.pending) return []; const r = only(e); return r && only(r) === e ? [[e, r]] : []; });
  for (const [l, r] of pairs) {
    if (c.same_amount.use === "accept" && !(l.reference && r.reference) && !hints.has(l) && !hints.has(r)) add("same_amount", [l], [r], ["Matched by amount and date only."]);
    else { hint(l, `Possible match: ${r.id} of ${r.date}, same amount.`); hint(r, `Possible match: ${l.id} of ${l.date}, same amount.`); }
  }

  // 4. Everything else stays open
  for (const e of [...free]) add("none", e.side === "left" ? [e] : [], e.side === "right" ? [e] : [], [...(e.pending ? ["Still pending in the source."] : []), ...(hints.get(e) ?? [])]);
  const used = lines.reduce((n, l) => n + l.left.length + l.right.length, 0); if (used !== left.length + right.length) throw new ReconcileError("INTERNAL_ERROR", "Not every entry was used.");
  return lines;
}
