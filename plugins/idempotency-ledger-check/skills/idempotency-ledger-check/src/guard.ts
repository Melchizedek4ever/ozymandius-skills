// Wrappers that take the lease, run the action and record the outcome, so no step can be forgotten.
import type { AcquireOptions, Ledger } from './ledger.js';
import { type Json, type LedgerResult, ProfileSchema, type ProfileInput } from './schemas.js';
import { snapshot } from './canonicalize.js';

/** Throw this only when it is certain that nothing happened. Any other error counts as "outcome unknown". */
export class NothingHappened extends Error { constructor(readonly retry: boolean, readonly code = 'NOT_APPLIED') { super(code); } }
/** Pass `key` to the service as its idempotency key, and `fence` if it can refuse older numbers. */
export interface EffectContext { key: string; fence: number; signal: AbortSignal }
export interface RunResult extends Omit<LedgerResult, 'status'> { status: 'EXECUTED' | 'REPLAY' | 'FAILED' | 'CONFLICT_DENIED' | 'HOLD_FOR_HUMAN_REVIEW'; /** Whether this call ran the action. */ executed: boolean | 'unknown' }

export async function runOnce(ledger: Ledger, request: unknown, effect: (ctx: EffectContext) => Promise<Json>, options: AcquireOptions = {}): Promise<RunResult> {
  const got = await ledger.checkOrAcquire(request, options), out = (status: RunResult['status'], executed: RunResult['executed'], extra: Partial<RunResult> = {}): RunResult => ({ ...got, status, executed, ...extra });
  if (got.status !== 'EXECUTE' || !got.lease) return out(got.status === 'EXECUTE' ? 'HOLD_FOR_HUMAN_REVIEW' : got.status, false);
  const lease = got.lease, stop = new AbortController(), room = Math.floor((lease.expires_at - ledger.now()) * 0.8); let timer: NodeJS.Timeout | undefined, value: Json;
  try { // the action must end well before the lease does
    value = await Promise.race([Promise.resolve().then(() => effect({ key: lease.key, fence: lease.fence, signal: stop.signal })), new Promise<never>((_, no) => { timer = setTimeout(() => { no(new Error('timeout')); stop.abort(); }, Math.max(room, 1)); })]);
  } catch (e) {
    const sure = e instanceof NothingHappened, w = await ledger.releaseOrFail(lease, sure ? (e.retry ? 'RETRYABLE' : 'TERMINAL') : 'UNKNOWN', sure ? { reason: e.code, retry_delay_ms: ProfileSchema.safeParse(options.profile).data?.retry_delay_ms ?? 0 } : {});
    const notes = w.ok ? [] : [w.reason ?? 'RECORD_NOT_SAVED'];
    return sure && w.ok ? out('FAILED', false, { state: w.record!.state, lease: null, reasons: [e.code] }) : out('HOLD_FOR_HUMAN_REVIEW', sure ? false : 'unknown', { lease: null, reasons: [sure ? e.code : 'OUTCOME_UNKNOWN', ...notes] });
  } finally { clearTimeout(timer); }
  let receipt: Json = null; const warnings = [...got.warnings]; try { receipt = snapshot(value); } catch { warnings.push('RECEIPT_NOT_STORED'); receipt = { receipt_not_stored: true }; }
  const w = await ledger.commitResult(lease, receipt);
  return w.ok ? out('EXECUTED', true, { state: 'COMPLETED', lease: null, receipt, warnings }) : out('HOLD_FOR_HUMAN_REVIEW', true, { lease: null, receipt, warnings, reasons: ['DONE_BUT_NOT_RECORDED', w.reason ?? 'COMMIT_FAILED'] });
}

/** Same shape as the ToolCall and ToolAdapter of write-authority-firewall. */
export interface GuardedCall { readonly tool: string; readonly action: string; readonly resource: Readonly<{ type: string; id: string }>; readonly args: Readonly<Record<string, Json>>; readonly actor_id: string; readonly run_id: string; readonly idempotency_key: string | null }
export interface GuardedAdapter { preview?(call: GuardedCall, signal: AbortSignal): Promise<{ before: Json; after: Json }>; execute(call: GuardedCall & { ledger_key?: string; fence?: number }, signal: AbortSignal): Promise<{ output: Json; after?: Json }> }
export interface GuardOptions {
  ledger: Ledger; tenant_id: string;
  /** The firewall's own NotApplied class. */ NotApplied: new () => Error;
  /** By `tool.action`. An action with no profile is refused. */ profiles: Readonly<Record<string, Omit<ProfileInput, 'action_type'>>>;
  probe?: (call: GuardedCall) => AcquireOptions['probe'];
}
/** Puts the ledger inside a firewall adapter. A repeat returns the saved output; the tool is not called again. */
export function guardAdapter(inner: GuardedAdapter, g: GuardOptions): GuardedAdapter {
  return {
    ...(inner.preview ? { preview: (c: GuardedCall, s: AbortSignal) => inner.preview!(c, s) } : {}),
    async execute(call, signal) {
      const action_type = `${call.tool}.${call.action}`, own = Object.hasOwn(g.profiles, action_type) ? g.profiles[action_type] : undefined; if (!own) throw new g.NotApplied();
      const profile = { ...own, action_type }, probe = g.probe?.(call); let after: Json | undefined;
      const r = await runOnce(g.ledger, { schema_version: 1, tenant_id: g.tenant_id, actor_id: call.actor_id, action_type, target_resource: `${call.resource.type}:${call.resource.id}`, payload: call.args, ...(own.key_fields || call.idempotency_key === null ? {} : { business_key: call.idempotency_key }) },
        async ({ key, fence, signal: mine }) => { try { const o = await inner.execute({ ...call, ledger_key: key, fence }, AbortSignal.any([signal, mine])); after = o.after; return o.output; } catch (e) { throw e instanceof g.NotApplied ? new NothingHappened(true) : e; } }, { profile, ...(probe ? { probe } : {}) });
      if (r.status === 'EXECUTED') return { output: r.receipt, ...(after === undefined ? {} : { after }) };
      if (r.status === 'REPLAY') return { output: r.receipt }; // no `after`: the state may have moved on since
      if (r.executed === false && (r.status === 'FAILED' || r.status === 'CONFLICT_DENIED')) throw new g.NotApplied(); // the firewall answers DENY
      throw new Error(`ledger: ${r.reasons.join(', ')}`); // the firewall answers HOLD_FOR_HUMAN_REVIEW
    },
  };
}
