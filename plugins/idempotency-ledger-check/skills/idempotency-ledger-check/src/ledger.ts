// The state machine. An action may run only after checkOrAcquire() returns EXECUTE, and every doubt ends in a hold.
import { randomUUID } from 'node:crypto';
import { type Derived, canonical, derive, snapshot } from './canonicalize.js';
import { type Json, type Lease, LeaseSchema, type LedgerRecord, type LedgerResult, ProfileSchema, type Profile, type ProfileInput, RecordSchema, Refusal, RequestSchema, type Status } from './schemas.js';
import type { LedgerStore } from './store.js';

export * from './canonicalize.js'; export * from './guard.js'; export * from './schemas.js'; export * from './store.js';

export interface LedgerOptions { store: LedgerStore; now?: () => number; sleep?: (ms: number) => Promise<void>; storage_timeout_ms?: number; wait_attempts?: number; wait_ms?: number }
/** Asks the service whether an earlier attempt went through. Must not change anything. Any doubt is UNKNOWN. */
export type Probe = (info: { key: string; fence: number; request_hash: string }) => Promise<{ outcome: 'APPLIED'; receipt: Json } | { outcome: 'NOT_APPLIED' } | { outcome: 'UNKNOWN' }>;
export interface AcquireOptions { profile?: ProfileInput; probe?: Probe }
/** RETRYABLE and TERMINAL both state that nothing happened. If that is not certain, it is UNKNOWN. */
export type Failure = 'RETRYABLE' | 'TERMINAL' | 'UNKNOWN';
export interface WriteResult { ok: boolean; reason: string | null; record: LedgerRecord | null }

class Timeout extends Error {}
export async function within<T>(ms: number, work: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([Promise.resolve().then(work), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Timeout()), ms); })]); } finally { clearTimeout(timer); }
}

export class Ledger {
  private readonly o: Required<LedgerOptions>;
  constructor(options: LedgerOptions) { this.o = { now: Date.now, sleep: ms => new Promise(r => setTimeout(r, ms)), storage_timeout_ms: 3_000, wait_attempts: 5, wait_ms: 200, ...options }; }
  now(): number { return this.o.now(); }

  private async io<T>(work: () => Promise<T>): Promise<T> { try { return await within(this.o.storage_timeout_ms, work); } catch { throw new Refusal('STORAGE_ERROR'); } }
  private async read(key: string): Promise<LedgerRecord | null> {
    const raw = await this.io(() => this.o.store.get(key)); if (raw === null) return null;
    const r = RecordSchema.safeParse(raw); if (!r.success || r.data.key !== key) throw new Refusal('LEDGER_RECORD_INVALID'); return r.data;
  }
  private swap(old: LedgerRecord, change: Partial<LedgerRecord>): Promise<LedgerRecord | null> {
    const next: LedgerRecord = { ...old, ...change, version: old.version + 1, updated_at: this.now() };
    return this.io(async () => await this.o.store.replace(next, old.version) === true ? next : null);
  }
  private leaseOf(r: LedgerRecord): Lease { return { key: r.key, lease_id: r.lease_id!, fence: r.fence, expires_at: r.expires_at! }; }

  /** What checkOrAcquire() would say now. Changes nothing, and is never permission to run: only a lease is. */
  async peek(request: unknown, options: AcquireOptions = {}): Promise<LedgerResult & { would: string }> {
    return this.guarded(async (d, res, profile) => {
      const r = await this.read(d.key); res.state = r?.state ?? null;
      const say = (status: Status, would: string, reason?: string): LedgerResult & { would: string } => ({ ...res, status, would, receipt: status === 'REPLAY' ? r!.receipt : null, reasons: reason ? [reason] : [] });
      if (!r) return say('EXECUTE', 'ACQUIRE_NEW');
      const s = this.settled(r, d, profile); if (s) return say(s.status, s.status === 'REPLAY' ? 'REPLAY' : 'STOP', s.reason);
      if (r.state === 'FAILED_RETRYABLE') return say('EXECUTE', 'ACQUIRE_RETRY');
      if (!this.expired(r, profile)) return say('HOLD_FOR_HUMAN_REVIEW', 'WAIT', 'LEASE_HELD_BY_ANOTHER_RUN');
      if (profile.on_expired_lease === 'TAKEOVER' && r.attempts >= profile.max_attempts) return say('HOLD_FOR_HUMAN_REVIEW', 'STOP', 'RETRY_BUDGET_USED');
      return profile.on_expired_lease === 'TAKEOVER' ? say('EXECUTE', 'TAKE_OVER') : say('HOLD_FOR_HUMAN_REVIEW', profile.on_expired_lease === 'VERIFY' ? 'VERIFY_FIRST' : 'STOP', 'EARLIER_OUTCOME_UNKNOWN');
    }, request, options).then(r => ({ would: 'STOP', ...r }));
  }

  private async guarded<R extends LedgerResult>(work: (d: Derived, res: LedgerResult, profile: Profile) => Promise<R>, request: unknown, options: AcquireOptions): Promise<R | LedgerResult> {
    const res: LedgerResult = { status: 'HOLD_FOR_HUMAN_REVIEW', reasons: [], warnings: [], key: null, request_hash: null, state: null, lease: null, receipt: null, left_out: [] };
    try {
      let req; try { req = RequestSchema.parse(snapshot(request)); } catch { throw new Refusal('REQUEST_INVALID'); }
      const p = ProfileSchema.safeParse(options.profile ?? { action_type: req.action_type }); if (!p.success) throw new Refusal('PROFILE_INVALID');
      const d = derive(req, p.data); Object.assign(res, { key: d.key, request_hash: d.request_hash, left_out: d.left_out, warnings: d.warnings });
      return await work(d, res, p.data);
    } catch (e) { return { ...res, status: 'HOLD_FOR_HUMAN_REVIEW', lease: null, receipt: null, reasons: [e instanceof Refusal ? e.code : 'INTERNAL_ERROR'] }; }
  }
  /** Answers that do not depend on who holds the lease. */
  private settled(r: LedgerRecord, d: Derived, p: Profile): { status: Status; reason: string } | null {
    if (r.request_hash !== d.request_hash) return { status: 'CONFLICT_DENIED', reason: 'PAYLOAD_CONFLICT' };
    if (r.state === 'COMPLETED') return { status: 'REPLAY', reason: 'ALREADY_COMPLETED' };
    if (r.state === 'FAILED_TERMINAL') return { status: 'CONFLICT_DENIED', reason: 'EARLIER_ATTEMPT_REFUSED' };
    if (r.state === 'FAILED_RETRYABLE') { if (r.attempts >= p.max_attempts) return { status: 'HOLD_FOR_HUMAN_REVIEW', reason: 'RETRY_BUDGET_USED' }; if (r.retry_at !== null && this.now() < r.retry_at) return { status: 'HOLD_FOR_HUMAN_REVIEW', reason: 'RETRY_TOO_SOON' }; }
    return null;
  }
  private expired(r: LedgerRecord, p: Profile): boolean { return this.now() >= r.expires_at! + p.takeover_grace_ms; }

  /** Claims the action, or says why not. */
  async checkOrAcquire(request: unknown, options: AcquireOptions = {}): Promise<LedgerResult> {
    return this.guarded(async (d, res, p) => {
      const answer = (status: Status, reason: string, r: LedgerRecord): LedgerResult => ({ ...res, status, reasons: [reason], state: r.state, receipt: status === 'REPLAY' ? r.receipt : null });
      const won = (r: LedgerRecord, reason: string): LedgerResult => { if (this.now() >= r.expires_at!) throw new Refusal('LEASE_TOO_SHORT'); return { ...res, status: 'EXECUTE', reasons: [reason], state: r.state, lease: this.leaseOf(r) }; };
      const fresh = (): Pick<LedgerRecord, 'state' | 'lease_id' | 'expires_at' | 'retry_at' | 'outcome_unknown' | 'reason'> => ({ state: 'IN_FLIGHT', lease_id: randomUUID(), expires_at: this.now() + p.lease_ms, retry_at: null, outcome_unknown: false, reason: null });
      for (let i = 0; ; i++) {
        const r = await this.read(d.key);
        if (!r) {
          const at = this.now(), first: LedgerRecord = { v: 1, key: d.key, request_hash: d.request_hash, tenant_id: (request as { tenant_id: string }).tenant_id, actor_id: (request as { actor_id: string }).actor_id, action_type: p.action_type, target_resource: (request as { target_resource: string }).target_resource, version: 1, fence: 1, attempts: 1, receipt: null, resolved_by: null, created_at: at, updated_at: at, ...fresh() };
          if (await this.io(() => this.o.store.insert(first)) === true) return won(first, 'FIRST_ATTEMPT');
        } else {
          const s = this.settled(r, d, p); if (s) return answer(s.status, s.reason, r);
          if (r.state === 'FAILED_RETRYABLE') { const n = await this.swap(r, { ...fresh(), fence: r.fence + 1, attempts: r.attempts + 1 }); if (n) return won(n, 'RETRY'); }
          else if (this.expired(r, p)) {
            const { on_expired_lease: rule } = p, probe = options.probe;
            if (rule === 'HOLD' || (rule === 'VERIFY' && !probe)) return answer('HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN', r);
            if (rule === 'TAKEOVER' && r.attempts >= p.max_attempts) return answer('HOLD_FOR_HUMAN_REVIEW', 'RETRY_BUDGET_USED', r);
            // The new fence locks out the old holder before anything else happens.
            const n = await this.swap(r, { ...fresh(), fence: r.fence + 1, attempts: r.attempts + 1 });
            if (n && rule === 'TAKEOVER') return won(n, 'LEASE_TAKEN_OVER');
            if (n) {
              let found: Awaited<ReturnType<Probe>> | null = null; try { found = await within(Math.floor(p.lease_ms / 2), () => probe!({ key: n.key, fence: n.fence, request_hash: n.request_hash })); } catch { /* counts as unknown */ }
              if (found?.outcome === 'APPLIED') { const c = await this.commitResult(this.leaseOf(n), found.receipt); if (!c.ok) throw new Refusal(c.reason ?? 'COMMIT_FAILED'); return answer('REPLAY', 'CONFIRMED_BY_SERVICE', c.record!); }
              if (found?.outcome === 'NOT_APPLIED' && r.attempts < p.max_attempts) return won(n, 'LEASE_TAKEN_OVER');
              const u = await this.swap(n, { outcome_unknown: true, expires_at: this.now(), attempts: r.attempts });
              return answer('HOLD_FOR_HUMAN_REVIEW', found?.outcome === 'NOT_APPLIED' ? 'RETRY_BUDGET_USED' : 'EARLIER_OUTCOME_UNKNOWN', u ?? n);
            }
          } else if (r.outcome_unknown) return answer('HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN', r);
        }
        if (i + 1 >= this.o.wait_attempts) return { ...res, state: r?.state ?? null, reasons: ['LEASE_HELD_BY_ANOTHER_RUN'] };
        await this.o.sleep(Math.round(this.o.wait_ms * (1 + Math.random() / 2)));
      }
    }, request, options);
  }

  private async update(lease: Lease, change: (r: LedgerRecord) => Partial<LedgerRecord> | string | null): Promise<WriteResult> {
    let record: LedgerRecord | null = null; const no = (reason: string): WriteResult => ({ ok: false, reason, record });
    try {
      const l = LeaseSchema.safeParse(lease); if (!l.success) return no('LEASE_INVALID');
      for (let i = 0; i < this.o.wait_attempts; i++) {
        record = await this.read(l.data.key); if (!record) return no('RECORD_MISSING');
        if (record.fence !== l.data.fence) return no('STALE_FENCE'); // someone took over since
        if (record.state === 'IN_FLIGHT' && record.lease_id !== l.data.lease_id) return no('STALE_FENCE');
        const c = change(record); if (typeof c === 'string') return no(c); if (c === null) return { ok: true, reason: null, record };
        const n = await this.swap(record, c); if (n) return { ok: true, reason: null, record: n };
      }
      return no('STORAGE_CONTENTION');
    } catch (e) { return no(e instanceof Refusal ? e.code : 'INTERNAL_ERROR'); }
  }
  /** Records that the action happened. Works after the lease ran out too, as long as nobody took over: it is still true. */
  commitResult(lease: Lease, receipt: Json): Promise<WriteResult> {
    let safe: Json; try { safe = snapshot(receipt); } catch { safe = { receipt_not_stored: true }; }
    return this.update(lease, r => r.state === 'COMPLETED' ? (canonical(r.receipt) === canonical(safe) ? null : 'ALREADY_COMPLETED_DIFFERENTLY')
      : r.state !== 'IN_FLIGHT' ? 'NOT_IN_FLIGHT' : { state: 'COMPLETED', lease_id: null, expires_at: null, retry_at: null, outcome_unknown: false, reason: null, receipt: safe });
  }
  releaseOrFail(lease: Lease, failure: Failure, options: { reason?: string; retry_delay_ms?: number } = {}): Promise<WriteResult> {
    const reason = /^[A-Z][A-Z0-9_]{0,79}$/.test(options.reason ?? '') ? options.reason! : failure === 'UNKNOWN' ? 'OUTCOME_UNKNOWN' : 'NOT_APPLIED', closed = { lease_id: null, expires_at: null, outcome_unknown: false, reason };
    return this.update(lease, r => {
      if (r.state !== 'IN_FLIGHT') return r.state === `FAILED_${failure}` ? null : 'NOT_IN_FLIGHT';
      if (failure === 'UNKNOWN') return r.outcome_unknown ? null : { outcome_unknown: true, reason }; // stays IN_FLIGHT, so nobody runs it again by accident
      if (r.outcome_unknown) return 'OUTCOME_ALREADY_UNKNOWN';
      return failure === 'TERMINAL' ? { ...closed, state: 'FAILED_TERMINAL', retry_at: null } : { ...closed, state: 'FAILED_RETRYABLE', retry_at: this.now() + (options.retry_delay_ms ?? 0) };
    });
  }
  /** Extends a lease that is still valid, for long work. */
  async renewLease(lease: Lease, lease_ms: number): Promise<{ ok: boolean; reason: string | null; lease: Lease | null }> {
    const w = await this.update(lease, r => r.state !== 'IN_FLIGHT' ? 'NOT_IN_FLIGHT' : r.outcome_unknown || this.now() >= r.expires_at! ? 'LEASE_EXPIRED' : { expires_at: Math.max(r.expires_at!, this.now() + lease_ms) });
    return { ok: w.ok, reason: w.reason, lease: w.ok ? this.leaseOf(w.record!) : null };
  }
  /** For a person who has looked in the service itself. Refused while a run may still be busy. */
  async resolveByHand(key: string, decision: { as: 'COMPLETED'; receipt: Json } | { as: 'RETRY' } | { as: 'TERMINAL' }, by: string): Promise<WriteResult> {
    try {
      const r = await this.read(key); if (!r) return { ok: false, reason: 'RECORD_MISSING', record: null };
      if (!by.trim()) return { ok: false, reason: 'NAME_MISSING', record: r };
      if (r.state === 'COMPLETED') return { ok: false, reason: 'ALREADY_COMPLETED', record: r };
      if (r.state === 'IN_FLIGHT' && this.now() < r.expires_at!) return { ok: false, reason: 'LEASE_STILL_LIVE', record: r };
      const closed = { lease_id: null, expires_at: null, retry_at: null, outcome_unknown: false, fence: r.fence + 1, reason: 'RESOLVED_BY_HAND', resolved_by: by.trim().slice(0, 200) };
      const n = await this.swap(r, decision.as === 'COMPLETED' ? { ...closed, state: 'COMPLETED', receipt: snapshot(decision.receipt) } : decision.as === 'RETRY' ? { ...closed, state: 'FAILED_RETRYABLE', attempts: 0 } : { ...closed, state: 'FAILED_TERMINAL' });
      return n ? { ok: true, reason: null, record: n } : { ok: false, reason: 'STORAGE_CONTENTION', record: r };
    } catch (e) { return { ok: false, reason: e instanceof Refusal ? e.code : 'INTERNAL_ERROR', record: null }; }
  }
}
