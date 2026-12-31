// State the firewall needs between calls. Swap MemoryStore for a database in production; reserve() must be one transaction.
import { randomUUID } from 'node:crypto';
import type { ApprovalLookup, ApprovalState } from './approval.js';
import type { Counter } from './policy.js';
import type { ApprovalRequest, Json } from './schemas.js';

export type KeyState = { state: 'NEW' } | { state: 'KEY_REUSED' } | { state: 'IN_FLIGHT' } | { state: 'UNKNOWN' } | { state: 'COMMITTED'; output: Json };
export interface ReserveInput { key: string | null; fingerprint: string; lease_ms: number; now: number; counters: Counter[]; approval_id: string | null }
export type Reservation = { state: 'RESERVED'; lease: string } | { state: 'REFUSED'; code: string };
export interface StateStore extends ApprovalLookup {
  /** What is known about an idempotency key. A lease that ran out without an answer is UNKNOWN, never NEW. */
  lookup(key: string, fingerprint: string, now: number): Promise<KeyState>;
  /** The code of the first counter with no room left, or null. */
  room(counters: Counter[], now: number): Promise<string | null>;
  /** Atomically: take the key, add to every counter and use up the approval. All of it or none of it. */
  reserve(input: ReserveInput): Promise<Reservation>;
  /** COMMITTED and UNKNOWN keep the key and the counts. RELEASED gives them back, but never the approval. */
  settle(lease: string, outcome: 'COMMITTED' | 'RELEASED' | 'UNKNOWN', output: Json): Promise<void>;
  /** Saves a request, or returns the live one for the same payload so people are not asked twice. */
  open(request: ApprovalRequest, now: number): Promise<{ request: ApprovalRequest; state: ApprovalState }>;
  reject(id: string): Promise<void>;
}

interface Entry { fingerprint: string; state: 'IN_FLIGHT' | 'UNKNOWN' | 'COMMITTED'; until: number; output: Json }
/** One process only, and empty after a restart. For tests, trials and single long-running runners. */
export class MemoryStore implements StateStore {
  private keys = new Map<string, Entry>();
  private hits = new Map<string, { at: number; add: number; lease: string }[]>();
  private leases = new Map<string, string | null>();
  private approvals = new Map<string, { request: ApprovalRequest; state: ApprovalState }>();
  private peek(key: string, fingerprint: string, now: number): KeyState {
    const e = this.keys.get(key); if (!e) return { state: 'NEW' };
    if (e.fingerprint !== fingerprint) return { state: 'KEY_REUSED' };
    if (e.state === 'COMMITTED') return { state: 'COMMITTED', output: e.output };
    return { state: e.state === 'IN_FLIGHT' && now < e.until ? 'IN_FLIGHT' : 'UNKNOWN' };
  }
  private full(counters: Counter[], now: number): string | null {
    for (const c of counters) {
      const live = (this.hits.get(c.key) ?? []).filter(h => c.window_ms === null || h.at > now - c.window_ms);
      if (live.reduce((n, h) => n + h.add, c.add) > c.limit) return c.code;
    }
    return null;
  }
  async lookup(key: string, fingerprint: string, now: number): Promise<KeyState> { return this.peek(key, fingerprint, now); }
  async room(counters: Counter[], now: number): Promise<string | null> { return this.full(counters, now); }
  async reserve(i: ReserveInput): Promise<Reservation> { // no await inside, so nothing can run in between
    const refuse = (code: string): Reservation => ({ state: 'REFUSED', code });
    if (i.key !== null) { const s = this.peek(i.key, i.fingerprint, i.now).state; if (s !== 'NEW') return refuse(s === 'KEY_REUSED' ? 'IDEMPOTENCY_KEY_REUSED' : 'ALREADY_IN_PROGRESS_OR_DONE'); }
    const full = this.full(i.counters, i.now); if (full) return refuse(full);
    const a = i.approval_id === null ? null : this.approvals.get(i.approval_id);
    if (a !== null) { if (a?.state !== 'OPEN') return refuse('APPROVAL_REPLAYED'); if (i.now >= a.request.expires_at) return refuse('APPROVAL_EXPIRED'); a.state = 'USED'; }
    const lease = randomUUID(); this.leases.set(lease, i.key);
    if (i.key !== null) this.keys.set(i.key, { fingerprint: i.fingerprint, state: 'IN_FLIGHT', until: i.now + i.lease_ms, output: null });
    for (const c of i.counters) this.hits.set(c.key, [...(this.hits.get(c.key) ?? []), { at: i.now, add: c.add, lease }]);
    return { state: 'RESERVED', lease };
  }
  async settle(lease: string, outcome: 'COMMITTED' | 'RELEASED' | 'UNKNOWN', output: Json): Promise<void> {
    const key = this.leases.get(lease); if (key === undefined) throw new Error('unknown lease');
    this.leases.delete(lease);
    if (outcome === 'RELEASED') { if (key !== null) this.keys.delete(key); for (const [k, h] of this.hits) this.hits.set(k, h.filter(x => x.lease !== lease)); return; }
    const e = key === null ? undefined : this.keys.get(key); if (e) { e.state = outcome; e.output = output; }
  }
  async get(id: string): Promise<{ request: ApprovalRequest; state: ApprovalState } | null> { const a = this.approvals.get(id); return a ? structuredClone(a) : null; }
  async open(request: ApprovalRequest, now: number): Promise<{ request: ApprovalRequest; state: ApprovalState }> {
    for (const a of this.approvals.values()) if (a.request.payload_hash === request.payload_hash && a.state !== 'USED' && now < a.request.expires_at) return structuredClone(a);
    this.approvals.set(request.approval_id, { request: structuredClone(request), state: 'OPEN' });
    return { request, state: 'OPEN' };
  }
  async reject(id: string): Promise<void> { const a = this.approvals.get(id); if (a?.state === 'OPEN') a.state = 'REJECTED'; }
}
