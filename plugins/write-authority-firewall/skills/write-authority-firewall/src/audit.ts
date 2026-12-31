// Append-only audit trail. Each event holds the hash of the one before, so a change or a gap in the middle shows.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { type Json, canonical, deepFreeze, hashOf, snapshot } from './schemas.js';

export type AuditEvent = Readonly<{ seq: number; at: number; type: 'INTENT' | 'OUTCOME'; prev_hash: string; hash: string; data: Json }>;
export interface AuditSink { append(event: AuditEvent): Promise<void> }
const START = '0'.repeat(64);
const digest = (e: Omit<AuditEvent, 'hash'>): string => hashOf('audit', { seq: e.seq, at: e.at, type: e.type, prev_hash: e.prev_hash, data: e.data });

/** Use one AuditLog per trail: two writers would fork the chain. */
export class AuditLog {
  private tail: Promise<unknown> = Promise.resolve(); private seq: number; private prev: string;
  constructor(private readonly sink: AuditSink, last?: AuditEvent) { this.seq = last ? last.seq + 1 : 0; this.prev = last?.hash ?? START; }
  record(type: AuditEvent['type'], data: Json, at: number): Promise<AuditEvent> {
    const run = this.tail.then(async () => {
      const body = { seq: this.seq, at, type, prev_hash: this.prev, data: snapshot(data, 8_388_608) }, event = deepFreeze({ ...body, hash: digest(body) });
      await this.sink.append(event); this.seq++; this.prev = event.hash; return event;
    });
    this.tail = run.catch(() => undefined); return run;
  }
}
/** Index of the first broken event, or -1. Compare the last hash with a copy kept elsewhere to notice a cut-off end. */
export function firstBrokenEvent(events: readonly AuditEvent[]): number {
  let prev = START;
  return events.findIndex((e, i) => { try { const bad = e.seq !== i || e.prev_hash !== prev || e.hash !== digest(e); prev = e.hash; return bad; } catch { return true; } });
}
export class MemorySink implements AuditSink { readonly events: AuditEvent[] = []; async append(e: AuditEvent): Promise<void> { this.events.push(e); } }

export const readAuditFile = (path: string): AuditEvent[] => readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as AuditEvent);
/** One JSON event per line, flushed to disk before the call goes on. Refuses to continue a damaged file. */
export function openAuditFile(path: string): AuditLog {
  const old = existsSync(path) ? readAuditFile(path) : [];
  if (firstBrokenEvent(old) !== -1) throw new Error('the audit file is damaged; keep it and start a new one');
  return new AuditLog({ async append(e) { const fd = openSync(path, 'a', 0o600); try { writeSync(fd, canonical(e) + '\n'); fsyncSync(fd); } finally { closeSync(fd); } } }, old.at(-1));
}
