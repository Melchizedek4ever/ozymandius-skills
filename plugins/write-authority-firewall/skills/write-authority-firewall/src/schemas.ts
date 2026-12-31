// Contracts shared by every module, plus canonical JSON, path matching and redaction.
import { createHash } from 'node:crypto';
import { z } from 'zod';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export const TIERS = ['READ', 'DRAFT', 'LOW_RISK_WRITE', 'HIGH_RISK_WRITE', 'DESTRUCTIVE'] as const;
export const TierSchema = z.enum(TIERS);
export type Tier = z.infer<typeof TierSchema>;
export const rank = (t: Tier): number => TIERS.indexOf(t);
export const isWrite = (t: Tier): boolean => rank(t) >= 2;

const Name = z.string().max(100).regex(/^[a-z0-9][a-z0-9_.-]*$/); // lower-case ASCII, so look-alike names cannot pass
const Id = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/-]*$/);
const IdPattern = z.string().max(200).regex(/^(\*|[A-Za-z0-9][A-Za-z0-9_.:@/-]*\*?)$/);
const Path = z.string().max(300).regex(/^([\w$-]+|\*)(\.([\w$-]+|\*))*(\.\*\*)?$/);
const Code = z.string().max(60).regex(/^[A-Z][A-Z0-9_]*$/);
const Count = z.number().int().min(1).max(1_000_000), Minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Seconds = z.number().int().min(1).max(31_536_000), Time = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const JsonSchema: z.ZodType<Json> = z.json() as z.ZodType<Json>;

export const ProposalSchema = z.strictObject({
  schema_version: z.literal(1), proposal_id: Id, run_id: Id, actor_id: Id, tool: Name, action: Name,
  resource: z.strictObject({ type: Name, id: Id }),
  args: z.record(z.string(), JsonSchema),
  idempotency_key: z.string().min(8).max(200).optional(), // required for everything except READ
  declared_tier: TierSchema.optional(), // a claim: it can only make the outcome stricter
});
export type Proposal = z.infer<typeof ProposalSchema>;

const Scalar = z.union([z.string(), z.number(), z.boolean()]);
export const AnomalySchema = z.discriminatedUnion('op', [
  z.strictObject({ code: Code, path: Path, op: z.enum(['in', 'not_in']), value: z.array(Scalar).min(1) }),
  z.strictObject({ code: Code, path: Path, op: z.literal('gt'), value: z.number() }),
  z.strictObject({ code: Code, path: Path, op: z.literal('present') }),
]);
export const RuleSchema = z.strictObject({
  id: Name, tool: Name, actions: z.array(Name).min(1), roles: z.array(Name).min(1), tier: TierSchema,
  resource: z.strictObject({ type: Name, ids: z.array(IdPattern).min(1), id_arg: Path.optional() }),
  lower_tier_reason: z.string().min(10).max(300).optional(),
  allowed_args: z.array(Path),
  amount: z.union([z.literal('none'), z.strictObject({ path: Path, unit: z.enum(['minor', 'major']), decimals: z.number().int().min(0).max(4).default(2), currency_path: Path.optional() })]).optional(),
  limits: z.strictObject({ per_run: Count, per_actor: z.strictObject({ count: Count, window_seconds: Seconds }) }).optional(),
  spend: z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), max_per_call_minor: Minor, max_per_run_minor: Minor, max_per_actor: z.strictObject({ minor: Minor, window_seconds: Seconds }), pool: Name.optional() }).optional(),
  approval: z.strictObject({ role: Name, ttl_seconds: z.number().int().min(60).max(604_800), approvals_needed: z.number().int().min(1).max(5).default(1), always: z.boolean().default(false), above_minor: Minor.optional() }).optional(),
  anomalies: z.array(AnomalySchema).default([]),
  redact: z.array(Path).default([]),
  timeout_ms: z.number().int().min(10).max(300_000).default(15_000),
});
export type Rule = z.infer<typeof RuleSchema>;
export const PolicySchema = z.strictObject({
  version: z.literal(1), policy_id: Name,
  default: z.enum(['DENY', 'HOLD_FOR_HUMAN_REVIEW']).default('DENY'), // there is no "allow" default
  actors: z.record(Id, z.strictObject({ roles: z.array(Name).min(1) })),
  approvers: z.record(Id, z.strictObject({ roles: z.array(Name).min(1), public_key: z.string().max(200).regex(/^[A-Za-z0-9+/]+=*$/) })),
  rules: z.array(RuleSchema).min(1),
});
export type Policy = z.infer<typeof PolicySchema>;

export const ClaimsSchema = z.strictObject({
  v: z.literal(1), approval_id: Id, payload_hash: Hash, expires_at: Time, approver_id: Id, approver_role: Name,
  decision: z.enum(['APPROVE', 'REJECT']), signed_at: Time,
});
export const SignedApprovalSchema = z.strictObject({ claims: ClaimsSchema, signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) });
export type SignedApproval = z.infer<typeof SignedApprovalSchema>;
export const DiffSchema = z.array(z.strictObject({ path: z.string(), before: JsonSchema, after: JsonSchema }));
export type Diff = z.infer<typeof DiffSchema>;
export const ApprovalRequestSchema = z.strictObject({
  approval_id: Id, payload_hash: Hash, proposal_hash: Hash, issued_at: Time, expires_at: Time,
  approver_role: Name, approvals_needed: z.number().int().min(1), reason_codes: z.array(z.string()), tier: TierSchema,
  proposal_id: Id, actor_id: Id, run_id: Id, tool: Name, action: Name, resource: z.strictObject({ type: Name, id: Id }),
  args: JsonSchema, diff: DiffSchema, redacted: z.array(z.string()),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export type Status = 'EXECUTED' | 'ALREADY_EXECUTED' | 'PREVIEW' | 'PENDING_APPROVAL' | 'HOLD_FOR_HUMAN_REVIEW' | 'DENY';
export interface FirewallResult {
  status: Status;
  /** Whether this call ran the tool. "unknown" means a person must look before anyone tries again. */
  executed: boolean | 'unknown';
  reasons: string[]; tier: Tier | null; rule_id: string | null; payload_hash: string | null;
  diff: Diff; approval: ApprovalRequest | null; output: Json;
}

/** Thrown to refuse a call with a stable reason code. The code is all that is ever shown. */
export class Refusal extends Error { constructor(readonly code: string, readonly status: 'DENY' | 'HOLD_FOR_HUMAN_REVIEW' = 'DENY') { super(code); } }

/** Canonical JSON: sorted keys, plain data only. Anything that could read two ways is refused. */
export function canonical(v: unknown, depth = 0): string {
  const bad = (): never => { throw new Refusal('NOT_PLAIN_JSON'); };
  if (depth > 32) bad();
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return !Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)) ? bad() : JSON.stringify(v);
  if (typeof v === 'string') return /\p{Surrogate}/u.test(v) ? bad() : JSON.stringify(v);
  if (Array.isArray(v)) return `[${Array.from(v, x => canonical(x, depth + 1)).join(',')}]`;
  if (typeof v !== 'object') return bad();
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) bad(); // class instances, dates and maps
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map(k => ['__proto__', 'constructor', 'prototype'].includes(k) ? bad() : `${canonical(k)}:${canonical(o[k], depth + 1)}`).join(',')}}`;
}
/** A private copy, so the caller cannot change a value after it was checked. */
export function snapshot(v: unknown, maxBytes = 262_144): Json { const s = canonical(v); if (Buffer.byteLength(s) > maxBytes) throw new Refusal('TOO_LARGE'); return JSON.parse(s) as Json; }
export const hashOf = (label: string, v: unknown): string => createHash('sha256').update(`waf:${label}:v1\n${canonical(v)}`).digest('hex');
export function deepFreeze<T>(v: T): T { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; }

export interface Leaf { path: string[]; value: Json }
/** Every end value with its path. Empty lists and objects count as end values. */
export function leaves(v: Json, path: string[] = []): Leaf[] {
  if (v === null || typeof v !== 'object') return [{ path, value: v }];
  const kids = Object.entries(v);
  return kids.length ? kids.flatMap(([k, x]) => leaves(x, [...path, k])) : [{ path, value: v }];
}
/** "*" stands for one step and a final "**" for one or more. */
export function matches(pattern: string, path: string[]): boolean {
  const p = pattern.split('.'), open = p.at(-1) === '**'; if (open) p.pop();
  return (open ? path.length > p.length : path.length === p.length) && p.every((s, i) => s === '*' || s === path[i]);
}

const SECRET_KEY = /(^|_)(passwords?|passwd|secrets?|tokens?|api_?keys?|authorization|cookies?|private_?key|card_?number|pan|cvv|cvc|ssn|pin)$/;
const isSecret = (path: string[], extra: string[]): boolean =>
  path.some((k, i) => SECRET_KEY.test(k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('-', '_').toLowerCase()) || extra.some(p => matches(p, path.slice(0, i + 1))));
export function redact(v: Json, extra: string[], hidden: Set<string>, path: string[] = []): Json {
  if (path.length && isSecret(path, extra)) { hidden.add(path.join('.')); return '[REDACTED]'; }
  if (v === null || typeof v !== 'object') return v;
  return Array.isArray(v) ? v.map((x, i) => redact(x, extra, hidden, [...path, String(i)])) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x, extra, hidden, [...path, k])]));
}
/** Changed end values only. A changed secret is listed, with its value hidden. */
export function diffOf(before: Json, after: Json, extra: string[], hidden: Set<string>): Diff {
  const map = (v: Json) => new Map(leaves(v).map(l => [JSON.stringify(l.path), l] as const)), b = map(before), a = map(after), out: Diff = [];
  for (const key of new Set([...b.keys(), ...a.keys()])) {
    const x = b.get(key), y = a.get(key); if (x && y && canonical(x.value) === canonical(y.value)) continue;
    const path = (x ?? y)!.path, secret = isSecret(path, extra), show = (l: Leaf | undefined): Json => !l ? null : secret ? '[REDACTED]' : l.value;
    if (secret) hidden.add(path.join('.'));
    if (path.length || (x?.value ?? null) !== null || (y?.value ?? null) !== null) out.push({ path: path.join('.'), before: show(x), after: show(y) });
  }
  return out;
}
