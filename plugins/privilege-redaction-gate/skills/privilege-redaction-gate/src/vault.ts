// Token map. It lives in memory, can be saved only in encrypted form, and refuses to be serialized any other way.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { inspect } from 'node:util';
import { z } from 'zod';
import { EntityTypeSchema, type EntityType } from './schemas.js';

export const TOKEN = /\[([A-Z]+(?:_[A-Z]+)*)_(\d{2,})(?:\.(\d+))?\]/g;
const NAMES = new Set<EntityType>(['CLIENT', 'COUNSEL', 'PARTY', 'PERSON', 'ORG']);
const EntrySchema = z.strictObject({ type: EntityTypeSchema, n: z.number().int().positive(), forms: z.array(z.string().min(1)).min(1) });
export interface Known { owner: string; type: EntityType; forms: string[] }
type Entry = z.infer<typeof EntrySchema>;
const StateSchema = z.strictObject({ v: z.literal(1), entries: z.array(z.tuple([z.string(), EntrySchema])) });
const MAGIC = Buffer.from('PRGVAULT1');
const key = (pass: string, salt: Buffer): Buffer => {
  if (pass.length < 12) throw new Error('the vault passphrase needs at least 12 characters');
  return scryptSync(pass, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
};

/** One value written two ways (123-45-6789, 123 45 6789) is one entity. */
export const canonical = (type: EntityType, value: string): string =>
  NAMES.has(type) ? 'NAME|' + value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/ (?:inc|incorporated|llc|l l c|corp|ltd|llp|pllc)$/, '')
    : ['EMAIL', 'ADDRESS', 'CUSTOM'].includes(type) ? type + '|' + value.toLowerCase().replace(/\s+/g, ' ').trim()
      : type === 'CRYPTO' ? type + '|' + value : type + '|' + value.toUpperCase().replace(/[^A-Z0-9]/g, '');

export class Vault {
  #entries = new Map<string, Entry>();

  /** [CLIENT_01] for the first written form, [CLIENT_01.2] for the second, so restoring is exact. */
  token(type: EntityType, value: string, owner = canonical(type, value)): string {
    let e = this.#entries.get(owner);
    if (!e) {
      const n = Math.max(0, ...[...this.#entries.values()].filter(x => x.type === type).map(x => x.n)) + 1;
      this.#entries.set(owner, (e = { type, n, forms: [] }));
    }
    let i = e.forms.indexOf(value);
    if (i < 0) i = e.forms.push(value) - 1;
    return `[${e.type}_${String(e.n).padStart(2, '0')}${i ? '.' + (i + 1) : ''}]`;
  }

  /** Names met earlier in the session, so a surname in the next document is still recognised. */
  known(): Known[] { return [...this.#entries].filter(([, e]) => NAMES.has(e.type)).map(([owner, e]) => ({ owner, type: e.type, forms: [...e.forms] })); }
  get size(): number { return this.#entries.size; }
  clone(): Vault { const v = new Vault(); v.#entries = structuredClone(this.#entries); return v; }
  replaceWith(other: Vault): void { this.#entries = structuredClone(other.#entries); }
  destroy(): void { this.#entries.clear(); }

  /** Put real values back into an AI reply. Tokens the vault does not know are left alone and reported. */
  rehydrate(text: string): { text: string; restored: number; unknown_tokens: string[]; altered_tokens: number } {
    const map = new Map<string, string>();
    for (const e of this.#entries.values()) e.forms.forEach((f, i) => map.set(`${e.type}_${String(e.n).padStart(2, '0')}${i ? '.' + (i + 1) : ''}`, f));
    let restored = 0; const unknown = new Set<string>();
    const out = text.replace(TOKEN, t => { const v = map.get(t.slice(1, -1)); if (v === undefined) { unknown.add(t); return t; } restored++; return v; });
    const types = EntityTypeSchema.options.map(t => t.replaceAll('_', '[ _]')).join('|');
    const altered = text.replace(TOKEN, '').match(new RegExp(`\\b(?:${types})[ _]\\d{2,}\\b`, 'gi'))?.length ?? 0;
    return { text: out, restored, unknown_tokens: [...unknown], altered_tokens: altered };
  }

  seal(passphrase: string): Buffer {
    const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(passphrase, salt), iv);
    c.setAAD(MAGIC);
    const body = Buffer.concat([c.update(JSON.stringify({ v: 1, entries: [...this.#entries] }), 'utf8'), c.final()]);
    return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
  }

  static open(file: Uint8Array, passphrase: string): Vault {
    const b = Buffer.from(file), m = MAGIC.length;
    if (b.length < m + 45 || !b.subarray(0, m).equals(MAGIC)) throw new Error('not a vault file');
    const d = createDecipheriv('aes-256-gcm', key(passphrase, b.subarray(m, m + 16)), b.subarray(m + 16, m + 28), { authTagLength: 16 });
    d.setAAD(MAGIC); d.setAuthTag(b.subarray(m + 28, m + 44));
    let plain: string;
    try { plain = Buffer.concat([d.update(b.subarray(m + 44)), d.final()]).toString('utf8'); } catch { throw new Error('wrong passphrase, or the vault file was changed'); }
    const v = new Vault(); v.#entries = new Map(StateSchema.parse(JSON.parse(plain)).entries); return v;
  }

  toJSON(): never { throw new Error('the vault cannot be serialized; use seal()'); }
  toString(): string { return '[vault]'; }
  [inspect.custom](): string { return '[vault]'; }
}
