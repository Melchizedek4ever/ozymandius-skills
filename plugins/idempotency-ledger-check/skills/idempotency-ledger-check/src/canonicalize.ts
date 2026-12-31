// Turns a request into two hashes: the key says "which action is this", the request hash says "with exactly which details".
import { createHash } from 'node:crypto';
import { type Json, type LedgerRequest, type Profile, Refusal } from './schemas.js';

/** Canonical JSON: sorted keys, plain data only. Anything that could read two ways is refused. */
export function canonical(v: unknown, depth = 0): string {
  const bad = (): never => { throw new Refusal('NOT_PLAIN_JSON'); };
  if (depth > 32) bad();
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return !Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)) ? bad() : JSON.stringify(v);
  if (typeof v === 'string') return /\p{Surrogate}/u.test(v) ? bad() : JSON.stringify(v);
  if (Array.isArray(v)) return `[${Array.from(v, x => canonical(x, depth + 1)).join(',')}]`;
  if (typeof v !== 'object') return bad();
  const proto: unknown = Object.getPrototypeOf(v); if (proto !== null && Object.getPrototypeOf(proto) !== null) bad();
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map(k => ['__proto__', 'constructor', 'prototype'].includes(k) ? bad() : `${canonical(k)}:${canonical(o[k], depth + 1)}`).join(',')}}`;
}
export function snapshot(v: unknown, maxBytes = 262_144): Json { const s = canonical(v); if (Buffer.byteLength(s) > maxBytes) throw new Refusal('TOO_LARGE'); return JSON.parse(s) as Json; }
const sha = (label: string, v: unknown): string => createHash('sha256').update(`ilc:${label}:v1\n${canonical(v)}`).digest('hex');

const NO_DECIMALS = new Set('BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'.split(' ')), THREE = new Set('BHD IQD JOD KWD LYD OMR TND'.split(' '));
/** "1250.00", "1250.0" and 1250 are one amount. Returned in the smallest unit, as text, so no digit is lost. */
export function minorUnits(value: Json | undefined, currency: string, unit: 'major' | 'minor'): string {
  const m = typeof value === 'number' || typeof value === 'string' ? /^(-?)(\d{1,18})(?:\.(\d+))?$/.exec(String(value)) : null; if (!m) throw new Refusal('MONEY_FIELD_INVALID');
  const places = unit === 'minor' ? 0 : NO_DECIMALS.has(currency) ? 0 : THREE.has(currency) ? 3 : 2, part = (m[3] ?? '').replace(/0+$/, '');
  if (part.length > places) throw new Refusal('MONEY_FIELD_INVALID');
  const n = BigInt(m[2]! + part.padEnd(places, '0')); return `${m[1] && n ? '-' : ''}${n}`;
}

const COMMON_VOLATILE = new Set('nonce timestamp requestid traceid correlationid attempt retrycount sentat receivedat'.split(' '));
const matches = (pattern: string, path: string[]): boolean => { const p = pattern.split('.'); return p.length === path.length && p.every((s, i) => s === '*' || s === path[i]); };
function pick(v: Json, pattern: string, path: string[] = []): { path: string[]; value: Json }[] {
  if (path.length && matches(pattern, path)) return [{ path, value: v }];
  return v === null || typeof v !== 'object' ? [] : Object.entries(v).flatMap(([k, x]) => pick(x, pattern, [...path, k]));
}

export interface Derived { key: string; request_hash: string; left_out: string[]; warnings: string[] }
export function derive(req: LedgerRequest, profile: Profile): Derived {
  if (profile.action_type !== req.action_type) throw new Refusal('PROFILE_MISMATCH');
  const { payload } = req, left: string[] = [], money = new Map<string, Json>(), id = (p: string[]): string => JSON.stringify(p);
  for (const m of profile.money_fields) {
    const hits = pick(payload, m.path); if (!hits.length) throw new Refusal('MONEY_FIELD_MISSING');
    let cur = m.currency; if (m.currency_path) { const c = pick(payload, m.currency_path); if (c.length !== 1 || typeof c[0]!.value !== 'string') throw new Refusal('CURRENCY_INVALID'); cur = c[0]!.value.trim().toUpperCase(); money.set(id(c[0]!.path), cur); }
    if (!cur || !/^[A-Z]{3}$/.test(cur)) throw new Refusal('CURRENCY_INVALID');
    for (const h of hits) money.set(id(h.path), { minor: minorUnits(h.value, cur, m.unit), currency: cur });
  }
  const keyPaths = new Set((profile.key_fields ?? []).flatMap(f => pick(payload, f).map(h => id(h.path))));
  const drop = (path: string[]): boolean => profile.volatile_fields.some(p => matches(p, path)) || (profile.drop_common_volatile && path.length === 1 && COMMON_VOLATILE.has(path[0]!.replace(/[_-]/g, '').toLowerCase()) && !keyPaths.has(id(path)) && !money.has(id(path)));
  const clean = (v: Json, path: string[]): Json => {
    const fixed = money.get(id(path)); if (fixed !== undefined) return fixed;
    if (typeof v === 'string') return v.normalize('NFC'); // é typed two ways is one letter
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x, i) => clean(x, [...path, String(i)])); // list order is kept: it can matter
    return Object.fromEntries(Object.entries(v).filter(([k]) => { const p = [...path, k], out = drop(p); if (out) { if (keyPaths.has(id(p)) || money.has(id(p))) throw new Refusal('VOLATILE_FIELD_IS_NEEDED'); left.push(p.join('.')); } return !out; }).map(([k, x]) => [k, clean(x, [...path, k])]));
  };
  const body = clean(payload, []), details = sha('request', { tenant_id: req.tenant_id, action_type: req.action_type, target_resource: req.target_resource, body });

  let identity: Json; const warnings: string[] = [];
  if (profile.key_fields) {
    if (req.business_key !== undefined) throw new Refusal('TWO_KEY_SOURCES'); // otherwise a caller could pick a fresh key
    identity = { fields: profile.key_fields.map(f => {
      const hits = pick(payload, f); if (!hits.length) throw new Refusal('KEY_FIELD_MISSING');
      return hits.map(h => { const m = money.get(id(h.path)); if (m !== undefined) return m; const s = typeof h.value === 'string' || typeof h.value === 'number' ? String(h.value).normalize('NFC').trim() : ''; if (!s) throw new Refusal('KEY_FIELD_INVALID'); return s; });
    }) };
  } else if (req.business_key !== undefined) identity = { business_key: req.business_key.normalize('NFC') };
  else { identity = { whole_request: details }; warnings.push('WHOLE_PAYLOAD_KEY'); } // a changed amount then looks like a new action
  const key = sha('key', { tenant_id: req.tenant_id, actor_id: profile.scope === 'tenant' ? null : req.actor_id, action_type: req.action_type, target_resource: req.target_resource, identity });
  return { key, request_hash: details, left_out: left.sort(), warnings };
}
