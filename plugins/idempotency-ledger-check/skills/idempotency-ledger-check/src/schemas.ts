// Contracts shared by every module.
import { z } from 'zod';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export const JsonSchema: z.ZodType<Json> = z.json() as z.ZodType<Json>;
const Id = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/-]*$/);
const Path = z.string().max(300).regex(/^([\w$-]+|\*)(\.([\w$-]+|\*))*$/);
const Hash = z.string().regex(/^[0-9a-f]{64}$/), Time = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), Whole = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const Code = z.string().max(80).regex(/^[A-Z][A-Z0-9_]*$/);

export const RequestSchema = z.strictObject({
  schema_version: z.literal(1), tenant_id: Id, actor_id: Id, action_type: Id, target_resource: Id,
  payload: z.record(z.string(), JsonSchema),
  business_key: z.string().trim().min(1).max(200).optional(), // the event itself, such as a webhook event ID
});
export type LedgerRequest = z.infer<typeof RequestSchema>;

/** How one kind of action is recognised and recovered. Written by the host, never by the agent. */
export const ProfileSchema = z.strictObject({
  action_type: Id,
  key_fields: z.array(Path).min(1).optional(), // what makes two requests the same action, such as invoice_id
  volatile_fields: z.array(Path).default([]), // left out of the request hash
  drop_common_volatile: z.boolean().default(true),
  money_fields: z.array(z.strictObject({ path: Path, unit: z.enum(['major', 'minor']), currency: z.string().regex(/^[A-Z]{3}$/).optional(), currency_path: Path.optional() })).default([]),
  scope: z.enum(['actor', 'tenant']).default('actor'), // "tenant": two actors asking for the same thing share one key
  lease_ms: z.number().int().min(100).max(86_400_000).default(60_000),
  takeover_grace_ms: z.number().int().min(0).max(3_600_000).default(5_000),
  max_attempts: z.number().int().min(1).max(100).default(3),
  retry_delay_ms: z.number().int().min(0).max(86_400_000).default(0),
  on_expired_lease: z.enum(['HOLD', 'VERIFY', 'TAKEOVER']).default('HOLD'),
  downstream_idempotent: z.boolean().default(false), // the service itself refuses a second call with the same key
}).refine(p => p.on_expired_lease !== 'TAKEOVER' || p.downstream_idempotent, { message: 'TAKEOVER needs downstream_idempotent: true', path: ['on_expired_lease'] })
  .refine(p => p.money_fields.every(m => !!m.currency !== !!m.currency_path), { message: 'give each money field either currency or currency_path', path: ['money_fields'] });
export type Profile = z.infer<typeof ProfileSchema>;
export type ProfileInput = z.input<typeof ProfileSchema>;

export const STATES = ['IN_FLIGHT', 'COMPLETED', 'FAILED_RETRYABLE', 'FAILED_TERMINAL'] as const;
export const RecordSchema = z.strictObject({
  v: z.literal(1), key: Hash, request_hash: Hash, tenant_id: Id, actor_id: Id, action_type: Id, target_resource: Id,
  state: z.enum(STATES), version: Whole, fence: Whole, attempts: z.number().int().min(0),
  lease_id: z.string().max(100).nullable(), expires_at: Time.nullable(), retry_at: Time.nullable(),
  outcome_unknown: z.boolean(), receipt: JsonSchema, reason: Code.nullable(), resolved_by: z.string().max(200).nullable(), created_at: Time, updated_at: Time,
}).refine(r => (r.state === 'IN_FLIGHT') === (r.lease_id !== null && r.expires_at !== null), { message: 'only an IN_FLIGHT record has a lease' });
export type LedgerRecord = z.infer<typeof RecordSchema>;
export const LeaseSchema = z.strictObject({ key: Hash, lease_id: z.string().min(1).max(100), fence: Whole, expires_at: Time });
export type Lease = z.infer<typeof LeaseSchema>;

export type Status = 'EXECUTE' | 'REPLAY' | 'CONFLICT_DENIED' | 'HOLD_FOR_HUMAN_REVIEW';
export interface LedgerResult {
  /** Only EXECUTE allows the action to run, and only with the lease that comes with it. */
  status: Status;
  reasons: string[]; warnings: string[]; key: string | null; request_hash: string | null; state: LedgerRecord['state'] | null;
  lease: Lease | null; receipt: Json; left_out: string[];
}
/** Carries a stable reason code. The code is all that is ever shown. */
export class Refusal extends Error { constructor(readonly code: string) { super(code); } }
