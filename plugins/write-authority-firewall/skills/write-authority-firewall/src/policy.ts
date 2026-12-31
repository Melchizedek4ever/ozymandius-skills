// Policy loading and the static decision. Nothing here has side effects or keeps state.
import { createPublicKey } from 'node:crypto';
import { type AnomalySchema, type Json, type Policy, PolicySchema, type Proposal, Refusal, type Rule, type Tier, canonical, hashOf, isWrite, leaves, matches, rank, snapshot } from './schemas.js';
import type { z } from 'zod';

const DESTRUCTIVE = 'delete drop truncate purge wipe destroy erase remove terminate'.split(' ');
const HIGH = 'pay payout transfer refund charge capture withdraw disburse grant revoke role roles permission permissions reset rotate disable execute exec release impersonate'.split(' ');
const LOW = 'create update set add insert write send post publish patch put upsert edit import sync cancel void move merge archive approve enable invite submit upload'.split(' ');
const DRAFTING = 'create update write edit'.split(' ');
/** The lowest tier an action name can honestly have. */
export function tierFloor(action: string): Tier {
  let w = action.split(/[_.-]/); const draft = w.includes('draft') || w.includes('drafts');
  if (draft) w = w.filter(x => !DRAFTING.includes(x));
  const has = (list: string[]): boolean => w.some(x => list.includes(x));
  return has(DESTRUCTIVE) ? 'DESTRUCTIVE' : has(HIGH) ? 'HIGH_RISK_WRITE' : has(LOW) ? 'LOW_RISK_WRITE' : draft ? 'DRAFT' : 'READ';
}
const SQL_START = /^[\s(]*(--|\/\*|(select|with|insert|update|delete|drop|truncate|merge|replace|alter|create|grant|revoke|call|exec|execute|copy|do|set|explain|begin|declare)\b)/i;
/** Finds writes hidden inside a harmless-looking call: SQL text, GraphQL mutations and HTTP methods. */
export function payloadFloor(args: Json): Tier {
  let top: Tier = 'READ'; const raise = (t: Tier): void => { if (rank(t) > rank(top)) top = t; };
  for (const { path, value } of leaves(args)) {
    if (typeof value !== 'string') continue;
    const keys = path.map(k => k.toLowerCase().replace(/[^a-z]/g, ''));
    if (keys.some(k => /(query|queries|graphql)$/.test(k)) && /\bmutation\b\s*(\w+\s*)?[({]/.test(value)) raise('HIGH_RISK_WRITE');
    if (keys.some(k => /sql$/.test(k)) || (keys.some(k => /(query|queries|statements?)$/.test(k)) && SQL_START.test(value))) {
      if (/\b(delete|drop|truncate)\b/i.test(value)) raise('DESTRUCTIVE');
      else if (/\b(insert|update|merge|replace|alter|create|grant|revoke|call|exec|execute|copy|into|do|set|vacuum|attach|pragma|load)\b|\/\*!|;\s*\S/i.test(value)) raise('HIGH_RISK_WRITE');
    }
    if (keys.some(k => /(method|verb)$/.test(k))) { const m = value.trim().toUpperCase(); if (m === 'DELETE') raise('DESTRUCTIVE'); else if (['POST', 'PUT', 'PATCH'].includes(m)) raise('HIGH_RISK_WRITE'); }
  }
  return top;
}

/** Problems a schema cannot express. Each one makes the whole policy unusable. */
function problems(p: Policy): string[] {
  const out: string[] = [], keys = new Set<string>(), ids = new Set<string>();
  for (const [id, a] of Object.entries(p.approvers)) {
    if (Object.hasOwn(p.actors, id)) out.push(`approver "${id}" is also an actor`);
    try { const k = createPublicKey({ key: Buffer.from(a.public_key, 'base64'), format: 'der', type: 'spki' }); if (k.asymmetricKeyType !== 'ed25519') throw new Error(); const der = k.export({ format: 'der', type: 'spki' }).toString('hex'); if (keys.has(der)) out.push(`approver "${id}" shares a key with another approver`); keys.add(der); }
    catch { out.push(`approver "${id}" has no valid Ed25519 public key`); }
  }
  for (const r of p.rules) {
    const say = (m: string): void => { out.push(`rule "${r.id}" ${m}`); }, a = r.approval;
    if (ids.has(r.id)) say('is defined twice'); ids.add(r.id);
    for (const x of r.actions) if (rank(tierFloor(x)) > rank(r.tier) && !r.lower_tier_reason) say(`calls "${x}" ${r.tier}, but the name says ${tierFloor(x)}; raise the tier or add lower_tier_reason`);
    if (isWrite(r.tier) && !r.limits) say('is a write and needs limits');
    if ((typeof r.amount === 'object') !== !!r.spend) say('needs both amount and spend, or neither');
    if (!a && (rank(r.tier) >= 3 || r.anomalies.length)) say('needs an approval block');
    if (a?.above_minor !== undefined && !r.spend) say('uses above_minor without spend');
    if (a && Object.values(p.approvers).filter(x => x.roles.includes(a.role)).length < a.approvals_needed) say(`needs ${a.approvals_needed} approver(s) with role "${a.role}"`);
    if (r.tier === 'DESTRUCTIVE' && r.resource.ids.includes('*')) say('is DESTRUCTIVE and may not cover every resource with "*"');
  }
  return out;
}
export class PolicyError extends Refusal { constructor(readonly details: string[]) { super('POLICY_INVALID'); } }
export function loadPolicy(raw: unknown): { policy: Policy; hash: string } {
  let copy: Json; try { copy = snapshot(raw, 4_194_304); } catch { throw new PolicyError(['the policy is not plain JSON']); }
  const r = PolicySchema.safeParse(copy);
  if (!r.success) throw new PolicyError(r.error.issues.map(i => `${i.path.join('.') || 'top level'}: ${i.message}`));
  const bad = problems(r.data); if (bad.length) throw new PolicyError(bad);
  return { policy: r.data, hash: hashOf('policy', r.data) };
}

export interface Counter { key: string; add: number; limit: number; window_ms: number | null; code: string }
export interface Evaluation {
  status: 'ALLOW' | 'NEEDS_APPROVAL' | 'DENY' | 'HOLD_FOR_HUMAN_REVIEW';
  reasons: string[]; tier: Tier | null; rule: Rule | null; amount_minor: number | null; counters: Counter[];
}

function amountOf(rule: Rule, args: Json): number | null {
  const all = leaves(args), spec = rule.amount;
  if (typeof spec !== 'object') {
    if (isWrite(rule.tier) && spec !== 'none' && all.some(l => l.path.some(k => /(^|_)(amount|total|price|sum)(_|$)/.test(k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase())))) throw new Refusal('AMOUNT_NOT_COVERED_BY_RULE');
    return null;
  }
  const { currency_path: cp } = spec, money = all.filter(l => l.path.some(k => /currency/i.test(k)));
  if (cp ? !money.some(l => matches(cp, l.path)) : money.length) throw new Refusal('CURRENCY_NOT_CHECKABLE');
  if (money.some(l => l.value !== rule.spend!.currency)) throw new Refusal('CURRENCY_NOT_ALLOWED');
  const hits = all.filter(l => matches(spec.path, l.path)); if (!hits.length) throw new Refusal('AMOUNT_MISSING');
  const places = spec.unit === 'major' ? spec.decimals : 0; let sum = 0;
  for (const { value } of hits) { // the amount is read from the arguments the tool will get, never from a claim
    const m = typeof value === 'number' || typeof value === 'string' ? /^(\d{1,15})(?:\.(\d+))?$/.exec(String(value)) : null;
    if (!m || (m[2] ?? '').length > places) throw new Refusal('AMOUNT_INVALID');
    sum += Number(m[1]! + (m[2] ?? '').padEnd(places, '0'));
    if (!Number.isSafeInteger(sum)) throw new Refusal('AMOUNT_INVALID');
  }
  return sum;
}
function flagged(a: z.infer<typeof AnomalySchema>, args: Json): boolean {
  const hits = leaves(args).filter(l => matches(a.path, l.path)).map(l => l.value);
  if (a.op === 'present') return hits.length > 0;
  if (!hits.length) return true; // a value that cannot be checked counts as an anomaly
  if (a.op === 'gt') return hits.some(v => typeof v !== 'number' || v > a.value);
  const listed = (v: Json): boolean => a.value.some(x => canonical(x) === canonical(v));
  return a.op === 'in' ? hits.some(listed) : !hits.every(listed);
}

/** Static decision: who, what, on which resource, with which arguments. Counters are checked later against the store. */
export function evaluatePolicy(policy: Policy, p: Proposal): Evaluation {
  const out: Evaluation = { status: 'DENY', reasons: [], tier: null, rule: null, amount_minor: null, counters: [] };
  const stop = (code: string, status: Evaluation['status'] = 'DENY'): Evaluation => ({ ...out, status, reasons: [code] });
  const actor = Object.hasOwn(policy.actors, p.actor_id) ? policy.actors[p.actor_id] : undefined;
  if (!actor) return stop('ACTOR_NOT_ALLOWED');
  const found = policy.rules.filter(r => r.tool === p.tool && r.actions.includes(p.action) && r.resource.type === p.resource.type
    && r.resource.ids.some(x => x.endsWith('*') ? p.resource.id.startsWith(x.slice(0, -1)) : x === p.resource.id));
  const rule = found[0];
  if (!rule) return stop('NO_MATCHING_RULE', policy.default);
  if (found.length > 1) return stop('AMBIGUOUS_RULES');
  out.rule = rule; out.tier = rule.tier;
  if (!rule.roles.some(r => actor.roles.includes(r))) return stop('ROLE_NOT_ALLOWED');
  if (rule.tier !== 'READ' && !p.idempotency_key) return stop('IDEMPOTENCY_KEY_MISSING');
  const all = leaves(p.args);
  if (all.some(l => l.path.length && !rule.allowed_args.some(a => matches(a, l.path)))) return stop('ARGUMENT_NOT_ALLOWED');
  const idArg = rule.resource.id_arg;
  if (idArg) { const hits = all.filter(l => matches(idArg, l.path)); if (!hits.length || hits.some(l => l.value !== p.resource.id)) return stop('RESOURCE_MISMATCH'); }
  if (rank(payloadFloor(p.args)) > rank(rule.tier) || (p.declared_tier && rank(p.declared_tier) > rank(rule.tier))) return stop('TIER_EXCEEDS_RULE');
  try { out.amount_minor = amountOf(rule, p.args); } catch (e) { if (e instanceof Refusal) return stop(e.code); throw e; }

  const key = (...k: string[]): string => JSON.stringify(k), { limits: l, spend: s, approval: a } = rule, n = out.amount_minor;
  if (l) out.counters.push(
    { key: key('calls', 'run', rule.id, p.actor_id, p.run_id), add: 1, limit: l.per_run, window_ms: null, code: 'RATE_LIMIT_RUN' },
    { key: key('calls', 'actor', rule.id, p.actor_id), add: 1, limit: l.per_actor.count, window_ms: l.per_actor.window_seconds * 1000, code: 'RATE_LIMIT_ACTOR' });
  if (s && n !== null) {
    if (n > s.max_per_call_minor) return stop('SPEND_LIMIT_CALL');
    const pool = s.pool ?? rule.id;
    out.counters.push(
      { key: key('spend', 'run', pool, s.currency, p.actor_id, p.run_id), add: n, limit: s.max_per_run_minor, window_ms: null, code: 'SPEND_LIMIT_RUN' },
      { key: key('spend', 'actor', pool, s.currency, p.actor_id), add: n, limit: s.max_per_actor.minor, window_ms: s.max_per_actor.window_seconds * 1000, code: 'SPEND_LIMIT_ACTOR' });
    const over = out.counters.find(c => c.add > c.limit); if (over) return stop(over.code);
  }
  if (rank(rule.tier) >= 3) out.reasons.push(`TIER_${rule.tier}`);
  if (a?.always) out.reasons.push('APPROVAL_ALWAYS');
  if (a?.above_minor !== undefined && n !== null && n > a.above_minor) out.reasons.push('AMOUNT_ABOVE_APPROVAL_LINE');
  for (const x of rule.anomalies) if (flagged(x, p.args)) out.reasons.push(`ANOMALY_${x.code}`);
  out.status = out.reasons.length ? 'NEEDS_APPROVAL' : 'ALLOW';
  return out;
}
