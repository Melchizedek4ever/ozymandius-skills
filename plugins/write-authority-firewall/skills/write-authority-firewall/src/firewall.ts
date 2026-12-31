// The one way to reach a tool that changes something. Every path that is not a clear yes ends in DENY, a request for approval, or a hold.
import { randomUUID } from 'node:crypto';
import { verifyApprovals } from './approval.js';
import type { AuditLog } from './audit.js';
import { evaluatePolicy, loadPolicy } from './policy.js';
import { type ApprovalRequest, type Diff, type FirewallResult, type Json, type Proposal, ProposalSchema, Refusal, canonical, deepFreeze, diffOf, hashOf, isWrite, redact, snapshot } from './schemas.js';
import type { StateStore } from './store.js';

export * from './approval.js'; export * from './audit.js'; export * from './policy.js'; export * from './schemas.js'; export * from './store.js';

export type ToolCall = Readonly<Pick<Proposal, 'tool' | 'action' | 'resource' | 'args' | 'actor_id' | 'run_id'> & { idempotency_key: string | null }>;
export interface ToolAdapter {
  /** Reads the current state and works out the new one. Must not change anything. Leave out values that always move, such as timestamps. */
  preview?(call: ToolCall, signal: AbortSignal): Promise<{ before: Json; after: Json }>;
  /** Makes the change. Pass idempotency_key on to the service if it takes one. `after` is the state seen afterwards. */
  execute(call: ToolCall, signal: AbortSignal): Promise<{ output: Json; after?: Json }>;
}
/** An adapter throws this only when it is certain that nothing changed. Any other error counts as "outcome unknown". */
export class NotApplied extends Error {}

export interface FirewallDeps { policy: unknown; adapters: Readonly<Record<string, ToolAdapter>>; store: StateStore; audit: AuditLog; now?: () => number; state_timeout_ms?: number }
/** Set by the host from its own sign-in and run records, never copied from the agent's proposal. */
export interface TrustedContext { actor_id: string; run_id: string; approvals?: unknown[]; dry_run?: boolean }

class Timeout extends Error {}
async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController(); let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([Promise.resolve().then(() => work(stop.signal)), new Promise<never>((_, no) => { timer = setTimeout(() => { no(new Timeout()); stop.abort(); }, ms); })]); }
  finally { clearTimeout(timer); }
}

export async function executeWithFirewall(rawProposal: unknown, deps: FirewallDeps, ctx: TrustedContext): Promise<FirewallResult> {
  const now = deps.now ?? Date.now, quick = deps.state_timeout_ms ?? 5_000;
  const state = <T>(work: () => Promise<T>): Promise<T> => within(quick, work);
  const res: FirewallResult = { status: 'HOLD_FOR_HUMAN_REVIEW', executed: false, reasons: [], tier: null, rule_id: null, payload_hash: null, diff: [], approval: null, output: null };
  let p: Proposal | null = null, policyHash: string | null = null, observed: Diff = [], approvers: string[] = [];
  const facts = (extra: Record<string, Json>): Json => ({
    proposal_id: p?.proposal_id ?? null, actor_id: p?.actor_id ?? null, run_id: p?.run_id ?? null, tool: p?.tool ?? null, action: p?.action ?? null, resource: p ? { ...p.resource } : null,
    tier: res.tier, rule_id: res.rule_id, policy_hash: policyHash, payload_hash: res.payload_hash, diff: res.diff, approval_id: res.approval?.approval_id ?? null, approvers, ...extra });
  const finish = async (status: FirewallResult['status'], ...reasons: string[]): Promise<FirewallResult> => {
    res.status = status; res.reasons.push(...reasons);
    try { await state(() => deps.audit.record('OUTCOME', facts({ status: res.status, executed: res.executed, reasons: res.reasons, observed_diff: observed }), now())); }
    catch { res.reasons.push('AUDIT_WRITE_FAILED'); if (res.status !== 'DENY') res.status = 'HOLD_FOR_HUMAN_REVIEW'; }
    return res;
  };

  try {
    try { p = ProposalSchema.parse(snapshot(rawProposal)); } catch { return await finish('DENY', 'PROPOSAL_MALFORMED'); }
    const { policy, hash } = loadPolicy(deps.policy); policyHash = hash;
    if (ctx.actor_id !== p.actor_id) return await finish('DENY', 'ACTOR_MISMATCH');
    if (ctx.run_id !== p.run_id) return await finish('DENY', 'RUN_MISMATCH');
    const ev = evaluatePolicy(policy, p), rule = ev.rule; res.tier = ev.tier; res.rule_id = rule?.id ?? null;
    if (ev.status === 'DENY' || ev.status === 'HOLD_FOR_HUMAN_REVIEW' || !rule) return await finish(ev.status === 'HOLD_FOR_HUMAN_REVIEW' ? ev.status : 'DENY', ...ev.reasons);
    const adapter = Object.hasOwn(deps.adapters, p.tool) ? deps.adapters[p.tool] : undefined;
    if (!adapter) return await finish('DENY', 'NO_ADAPTER');

    // Has this exact request been here before? A READ is always run again.
    const proposalHash = hashOf('proposal', p), key = rule.tier === 'READ' ? null : JSON.stringify([p.actor_id, p.idempotency_key]);
    if (key !== null) {
      const seen = await state(() => deps.store.lookup(key, proposalHash, now()));
      if (seen.state === 'COMMITTED') { res.output = seen.output; return await finish('ALREADY_EXECUTED', 'IDEMPOTENT_REPEAT'); }
      if (seen.state === 'KEY_REUSED') return await finish('DENY', 'IDEMPOTENCY_KEY_REUSED');
      if (seen.state !== 'NEW') return await finish('HOLD_FOR_HUMAN_REVIEW', seen.state === 'IN_FLIGHT' ? 'ALREADY_IN_PROGRESS' : 'EARLIER_OUTCOME_UNKNOWN');
    }
    const full = await state(() => deps.store.room(ev.counters, now())); if (full !== null) return await finish('DENY', full);

    // Work out the change before anyone is asked to approve it.
    const call: ToolCall = deepFreeze({ tool: p.tool, action: p.action, resource: { ...p.resource }, args: snapshot(p.args) as Record<string, Json>, actor_id: p.actor_id, run_id: p.run_id, idempotency_key: p.idempotency_key ?? null });
    const hidden = new Set<string>(); let plan: { before: Json; after: Json } | null = null;
    if (isWrite(rule.tier)) {
      if (!adapter.preview) return await finish('DENY', 'PREVIEW_NOT_SUPPORTED');
      try { const v = await within(rule.timeout_ms, s => adapter.preview!(call, s)); plan = { before: snapshot(v.before), after: snapshot(v.after) }; }
      catch (e) { return await finish('HOLD_FOR_HUMAN_REVIEW', e instanceof Timeout ? 'PREVIEW_TIMEOUT' : 'PREVIEW_FAILED'); }
      res.diff = diffOf(plan.before, plan.after, rule.redact, hidden);
    }
    const payloadHash = res.payload_hash = hashOf('payload', { proposal: p, policy: hash, rule: rule.id, tier: rule.tier, plan });
    if (ctx.dry_run) return await finish('PREVIEW', ...(ev.status === 'NEEDS_APPROVAL' ? ['WOULD_NEED_APPROVAL', ...ev.reasons] : ['WOULD_RUN']));

    let approvalId: string | null = null;
    if (ev.status === 'NEEDS_APPROVAL') {
      const a = rule.approval; if (!a) return await finish('DENY', 'APPROVAL_NOT_CONFIGURED');
      if (!ctx.approvals?.length) {
        const at = now(), args = redact(call.args, rule.redact, hidden);
        const req: ApprovalRequest = { approval_id: randomUUID(), payload_hash: payloadHash, proposal_hash: proposalHash, issued_at: at, expires_at: at + a.ttl_seconds * 1000, approver_role: a.role, approvals_needed: a.approvals_needed, reason_codes: ev.reasons, tier: rule.tier, proposal_id: p.proposal_id, actor_id: p.actor_id, run_id: p.run_id, tool: p.tool, action: p.action, resource: { ...p.resource }, args, diff: res.diff, redacted: [...hidden] };
        const saved = await state(() => deps.store.open(req, at)); res.approval = saved.request;
        return saved.state === 'OPEN' ? await finish('PENDING_APPROVAL', ...ev.reasons) : await finish('DENY', 'APPROVAL_REJECTED');
      }
      const v = await state(() => verifyApprovals(ctx.approvals!, policy, deps.store, payloadHash, proposalHash, now));
      res.approval = v.request; approvers = v.approvers;
      if (v.kind === 'REJECTED') { await state(() => deps.store.reject(v.request.approval_id)); return await finish('DENY', 'APPROVAL_REJECTED'); }
      if (v.kind === 'NEED_MORE') return await finish('PENDING_APPROVAL', 'MORE_APPROVALS_NEEDED');
      approvalId = v.request.approval_id;
    }

    // Write down the intent, take the reservation, then act. No audit trail or no reservation means no action.
    try { await state(() => deps.audit.record('INTENT', facts({}), now())); } catch { return await finish('DENY', 'AUDIT_UNAVAILABLE'); }
    const slot = await state(() => deps.store.reserve({ key, fingerprint: proposalHash, lease_ms: rule.timeout_ms + 2 * quick, now: now(), counters: ev.counters, approval_id: approvalId }));
    if (slot.state !== 'RESERVED') return await finish('DENY', slot.code);
    const settle = async (outcome: 'COMMITTED' | 'RELEASED' | 'UNKNOWN', output: Json = null): Promise<boolean> => { try { await state(() => deps.store.settle(slot.lease, outcome, output)); return true; } catch { return false; } };
    let done: { output: Json; after?: Json };
    res.executed = 'unknown';
    try { done = await within(rule.timeout_ms, s => adapter.execute(call, s)); }
    catch (e) {
      if (e instanceof NotApplied) { res.executed = false; await settle('RELEASED'); return await finish('DENY', 'ADAPTER_REFUSED'); }
      await settle('UNKNOWN'); return await finish('HOLD_FOR_HUMAN_REVIEW', e instanceof Timeout ? 'ADAPTER_TIMEOUT' : 'ADAPTER_ERROR', 'OUTCOME_UNKNOWN');
    }
    res.executed = true; const warn: string[] = [];
    try { res.output = snapshot(done.output, 4_194_304); } catch { warn.push('OUTPUT_NOT_PLAIN_JSON'); }
    if (!await settle('COMMITTED', res.output)) warn.push('STATE_WRITE_FAILED');
    if (plan && done.after !== undefined) {
      try { const after = snapshot(done.after); observed = diffOf(plan.before, after, rule.redact, hidden); if (canonical(after) !== canonical(plan.after)) warn.push('RESULT_DIFFERS_FROM_PREVIEW'); }
      catch { warn.push('RESULT_NOT_CHECKABLE'); }
    }
    return await finish(warn.length ? 'HOLD_FOR_HUMAN_REVIEW' : 'EXECUTED', ...warn);
  } catch (e) {
    return e instanceof Refusal ? finish(e.status, e.code) : finish('HOLD_FOR_HUMAN_REVIEW', e instanceof Timeout ? 'STATE_STORE_TIMEOUT' : 'INTERNAL_ERROR');
  }
}
