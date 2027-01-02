// The token map. It lives in memory for one run, runs out by itself and refuses to be printed, logged or saved.
import { inspect } from "node:util";
import { type EntityClass, PREFIX } from "./schemas.js";

export const TOKEN = /\[([A-Z]+(?:_[A-Z]+)*)_(\d{2,}|[A-Z]{1,3})(?:\.(\d+))?\]/g;
export class VaultError extends Error { constructor() { super("The vault has run out, was closed or belongs to another run."); } }
/** A, B ... Z, AA, AB ... */
const letters = (n: number): string => n > 26 ? letters(Math.floor((n - 1) / 26)) + letters(((n - 1) % 26) + 1) : String.fromCharCode(64 + n);
export interface Rehydrated { text: string; restored: number; unknown_tokens: string[]; altered_tokens: number; /** True if nothing unknown or altered is left. */ complete: boolean }

export class MatterVault {
  #owners = new Map<string, { base: string; forms: string[] }>(); #count = new Map<string, number>(); #values = new Map<string, string>(); #until: number; #closed = false; readonly #now: () => number;
  constructor(readonly run_id: string, minutes = 30, now: () => number = Date.now) { this.#now = now; this.#until = now() + minutes * 60_000; }
  #check(): void { if (this.#now() >= this.#until) this.destroy(); if (this.#closed) throw new VaultError(); }
  /** A name for logs. It says which run the map belongs to and nothing about its content. */
  get ref(): string { return `vault:memory:${this.run_id}`; }
  get size(): number { return this.#values.size; }
  has(token: string): boolean { this.#check(); return this.#values.has(token); }

  /** The same value always gets the same token. Another spelling of it gets the same token with .2, .3, so restoring is exact. */
  token(cls: EntityClass, value: string, owner: string): string {
    this.#check(); const key = `${cls} ${owner}`; let e = this.#owners.get(key);
    if (!e) { const n = (this.#count.get(cls) ?? 0) + 1; this.#count.set(cls, n); this.#owners.set(key, e = { base: `${PREFIX[cls]}_${cls === "COUNTERPARTY" ? letters(n) : String(n).padStart(2, "0")}`, forms: [] }); }
    let i = e.forms.indexOf(value); if (i < 0) i = e.forms.push(value) - 1;
    const t = `[${e.base}${i ? `.${i + 1}` : ""}]`; this.#values.set(t, value); return t;
  }
  /** Tokens of privilege-redaction-gate get a prefix, so that its [CLIENT_01] and ours cannot be mixed up. */
  adopt(foreign: string): string { this.#check(); const t = `[GATE_${foreign.slice(1)}`; this.#values.set(t, foreign); return t; }

  rehydrate(text: string): Rehydrated {
    this.#check(); let restored = 0; const unknown = new Set<string>();
    const out = text.replace(TOKEN, (t) => { const v = this.#values.get(t); if (v === undefined) { unknown.add(t); return t; } restored++; return v; });
    const kinds = Object.values(PREFIX).map((p) => p.replace("_", "[ _-]?")).join("|"), altered = text.replace(TOKEN, " ").match(new RegExp(`\\[\\s*(?:GATE[ _-])?(?:${kinds})[ _-]|\\b(?:GATE_)?(?:${kinds})_(?:\\d{2,}|[A-Z]{1,3}\\b)`, "gi"))?.length ?? 0;
    return { text: out, restored, unknown_tokens: [...unknown], altered_tokens: altered, complete: !unknown.size && !altered };
  }
  clone(): MatterVault { this.#check(); const v = new MatterVault(this.run_id, 1, this.#now); v.#until = this.#until; v.#take(this); return v; }
  replaceWith(o: MatterVault): void { this.#check(); this.#take(o); }
  #take(o: MatterVault): void { this.#owners = new Map([...o.#owners].map(([k, e]) => [k, { base: e.base, forms: [...e.forms] }])); this.#count = new Map(o.#count); this.#values = new Map(o.#values); }
  destroy(): void { this.#closed = true; this.#owners.clear(); this.#count.clear(); this.#values.clear(); }
  toJSON(): string { return this.ref; }
  toString(): string { return this.ref; }
  [inspect.custom](): string { return this.ref; }
}
