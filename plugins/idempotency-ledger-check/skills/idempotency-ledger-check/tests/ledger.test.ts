import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FileStore, type GuardedAdapter, type GuardedCall, type Json, Ledger, type LedgerResult, type LedgerStore, MemoryStore, NothingHappened, type ProfileInput, ProfileSchema, SQL_TABLE, type SqliteLike, canonical, derive, guardAdapter, minorUnits, postgresStore, redisStore, runOnce, sqliteStore } from '../src/ledger.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- tests build broken input on purpose
const request = (o: Any = {}): Any => ({ schema_version: 1, tenant_id: 'acme', actor_id: 'ap-bot', action_type: 'payments.create', target_resource: 'vendor:V-1', payload: { invoice: 'INV-1', amount: '250.00', currency: 'USD' }, ...o });
const pay = (o: Any = {}): Any => request({ payload: { ...request().payload, ...o } });
const profile = (o: Partial<ProfileInput> = {}): ProfileInput => ({ action_type: 'payments.create', key_fields: ['invoice'], money_fields: [{ path: 'amount', unit: 'major', currency_path: 'currency' }], lease_ms: 1000, takeover_grace_ms: 100, ...o });
function world(store: LedgerStore = new MemoryStore()) {
  const w = { time: 1_800_000_000_000, sleeps: 0, store, make: () => new Ledger({ store, now: () => w.time, sleep: async () => { w.sleeps++; await new Promise(r => setImmediate(r)); }, storage_timeout_ms: 40 }) };
  return { w, ledger: w.make() };
}
const is = (r: { status: string; reasons: string[] }, status: string, reason?: string): void => { assert.equal(r.status, status, r.reasons.join()); if (reason) assert.ok(r.reasons.includes(reason), `${reason} not in ${r.reasons.join()}`); };
const keyOf = (r: Any, p: ProfileInput = profile()) => derive(r, ProfileSchema.parse(p));

test('the same request written differently gives the same hashes', () => {
  const a = keyOf(pay()), same = (r: Any, p?: ProfileInput): void => { const b = keyOf(r, p); assert.equal(b.key, a.key); assert.equal(b.request_hash, a.request_hash); };
  same(request({ payload: { currency: 'usd', amount: 250, invoice: 'INV-1' } })); same(pay({ amount: '250.0' })); same(pay({ amount: '250' }));
  same(pay({ timestamp: 1, nonce: 'x', requestId: 'r', retry_count: 4 })); assert.deepEqual(keyOf(pay({ nonce: 'x' })).left_out, ['nonce']);
  same(pay({ trace: 'abc' }), profile({ volatile_fields: ['trace'] }));
  assert.equal(keyOf(pay({ note: 'caf\u00e9' })).request_hash, keyOf(pay({ note: 'cafe\u0301' })).request_hash);
});

test('a material change keeps the key and changes the request hash', () => {
  const a = keyOf(pay()); for (const r of [pay({ amount: '250.01' }), pay({ currency: 'EUR' }), pay({ extra: 1 }), pay({ data: { timestamp: 1 } })]) { const b = keyOf(r); assert.equal(b.key, a.key); assert.notEqual(b.request_hash, a.request_hash); }
  for (const o of [{ tenant_id: 'other' }, { actor_id: 'other' }, { target_resource: 'vendor:V-2' }]) assert.notEqual(keyOf(request(o)).key, a.key);
  assert.equal(keyOf(request({ actor_id: 'other' }), profile({ scope: 'tenant' })).key, keyOf(pay(), profile({ scope: 'tenant' })).key);
  assert.equal(keyOf(pay({ invoice: ' INV-1 ' })).key, a.key, 'stray spaces do not make a new invoice'); assert.notEqual(keyOf(pay({ invoice: 'INV-2' })).key, a.key);
});

test('money is compared exactly, by currency', () => {
  assert.equal(minorUnits('1250.00', 'USD', 'major'), '125000'); assert.equal(minorUnits(1250, 'JPY', 'major'), '1250'); assert.equal(minorUnits('1.5', 'KWD', 'major'), '1500'); assert.equal(minorUnits('-0.00', 'USD', 'major'), '0'); assert.equal(minorUnits(125000, 'USD', 'minor'), '125000');
  assert.equal(minorUnits('999999999999999999.99', 'USD', 'major'), '99999999999999999999');
  for (const [v, c] of [['1,250', 'USD'], ['1.005', 'USD'], ['1.5', 'JPY'], ['1e3', 'USD'], ['', 'USD'], [null, 'USD']] as const) assert.throws(() => minorUnits(v, c, 'major'));
});

test('bad requests and profiles are held, never run', async () => {
  const { ledger } = world(), held = async (r: unknown, reason: string, p: Any = profile()): Promise<void> => { const x = await ledger.checkOrAcquire(r, { profile: p }); is(x, 'HOLD_FOR_HUMAN_REVIEW', reason); assert.equal(x.lease, null); };
  for (const r of [null, {}, request({ extra: 1 }), request({ tenant_id: '' }), pay({ when: new Date() }), pay({ n: 2 ** 60 })]) await held(r, 'REQUEST_INVALID');
  await held(pay({ invoice: undefined }), 'REQUEST_INVALID'); await held(request({ payload: { amount: 1, currency: 'USD' } }), 'KEY_FIELD_MISSING'); await held(pay({ invoice: '  ' }), 'KEY_FIELD_INVALID'); await held(pay({ invoice: null }), 'KEY_FIELD_INVALID');
  await held(pay({ amount: 'lots' }), 'MONEY_FIELD_INVALID'); await held(pay({ currency: 'dollars' }), 'CURRENCY_INVALID'); await held(request({ business_key: 'mine' }), 'TWO_KEY_SOURCES');
  await held(pay(), 'PROFILE_MISMATCH', profile({ action_type: 'other' })); await held(pay(), 'PROFILE_INVALID', profile({ on_expired_lease: 'TAKEOVER' })); await held(pay(), 'VOLATILE_FIELD_IS_NEEDED', profile({ volatile_fields: ['amount'] }));
});

test('a webhook replayed ten times runs once and returns the first receipt', async () => {
  const { ledger } = world(); let sent = 0; const event = (n: number): Any => request({ action_type: 'email.send', business_key: 'evt_123', payload: { to: 'c-9', received_at: n } });
  const first = await runOnce(ledger, event(0), async () => ({ message_id: `m-${++sent}` })); is(first, 'EXECUTED'); assert.equal(first.executed, true);
  for (let n = 1; n <= 10; n++) { const r = await runOnce(ledger, event(n), async () => ({ message_id: `m-${++sent}` })); is(r, 'REPLAY', 'ALREADY_COMPLETED'); assert.deepEqual(r.receipt, { message_id: 'm-1' }); assert.equal(r.executed, false); }
  assert.equal(sent, 1);
});

test('the same key with other details is refused in every state', async () => {
  const { ledger } = world(), opt = { profile: profile() }, a = await ledger.checkOrAcquire(pay(), opt); is(a, 'EXECUTE', 'FIRST_ATTEMPT');
  const other = async (): Promise<void> => { const r = await ledger.checkOrAcquire(pay({ amount: '999.00' }), opt); is(r, 'CONFLICT_DENIED', 'PAYLOAD_CONFLICT'); assert.equal(r.receipt, null); assert.equal(r.lease, null); };
  await other(); await ledger.releaseOrFail(a.lease!, 'RETRYABLE'); await other();
  const b = await ledger.checkOrAcquire(pay(), opt); is(b, 'EXECUTE', 'RETRY'); await ledger.commitResult(b.lease!, 'ok'); await other(); is(await ledger.peek(pay({ amount: '999.00' }), opt), 'CONFLICT_DENIED', 'PAYLOAD_CONFLICT');
});

test('with no key fields and no business key, the result warns', async () => { const { ledger } = world(), r = await ledger.checkOrAcquire(request()); is(r, 'EXECUTE'); assert.deepEqual(r.warnings, ['WHOLE_PAYLOAD_KEY']); });

test('twenty calls racing: one runs, the others wait or stop', async () => {
  const { ledger } = world(); let runs = 0; const all = await Promise.all(Array.from({ length: 20 }, () => runOnce(ledger, pay(), async () => { runs++; await new Promise(r => setTimeout(r, 5)); return 'paid'; }, { profile: profile() })));
  assert.equal(runs, 1); assert.equal(all.filter(r => r.status === 'EXECUTED').length, 1); for (const r of all) if (r.status !== 'EXECUTED') assert.ok(r.status === 'REPLAY' || r.reasons.includes('LEASE_HELD_BY_ANOTHER_RUN'), r.reasons.join());
});

test('a live lease is waited for, then held once the budget is used', async () => {
  const { w, ledger } = world(); await ledger.checkOrAcquire(pay(), { profile: profile() }); const r = await ledger.checkOrAcquire(pay(), { profile: profile() }); is(r, 'HOLD_FOR_HUMAN_REVIEW', 'LEASE_HELD_BY_ANOTHER_RUN'); assert.equal(w.sleeps, 4);
});

test('an expired lease is held by default, and only after the grace time counts as expired', async () => {
  const { w, ledger } = world(), opt = { profile: profile() }; await ledger.checkOrAcquire(pay(), opt);
  w.time += 1099; is(await ledger.checkOrAcquire(pay(), opt), 'HOLD_FOR_HUMAN_REVIEW', 'LEASE_HELD_BY_ANOTHER_RUN'); w.time += 1; is(await ledger.checkOrAcquire(pay(), { ...opt, probe: async () => ({ outcome: 'NOT_APPLIED' }) }), 'HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN'); is(await ledger.checkOrAcquire(pay(), opt), 'HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN');
  is(await ledger.checkOrAcquire(pay(), { profile: profile({ on_expired_lease: 'VERIFY' }) }), 'HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN');
});

test('takeover raises the fence and locks out the old holder', async () => {
  const { w, ledger } = world(), opt = { profile: profile({ on_expired_lease: 'TAKEOVER', downstream_idempotent: true, max_attempts: 2 }) }, old = await ledger.checkOrAcquire(pay(), opt); w.time += 1100;
  const both = await Promise.all([ledger.checkOrAcquire(pay(), opt), w.make().checkOrAcquire(pay(), opt)]), won = both.filter(r => r.status === 'EXECUTE'); assert.equal(won.length, 1); is(won[0]!, 'EXECUTE', 'LEASE_TAKEN_OVER'); assert.equal(won[0]!.lease!.fence, 2);
  for (const late of [await ledger.commitResult(old.lease!, 'late'), await ledger.releaseOrFail(old.lease!, 'RETRYABLE'), await ledger.renewLease(old.lease!, 1000)]) { assert.equal(late.ok, false); assert.equal(late.reason, 'STALE_FENCE'); }
  w.time += 1100; is(await ledger.checkOrAcquire(pay(), opt), 'HOLD_FOR_HUMAN_REVIEW', 'RETRY_BUDGET_USED'); is(await ledger.peek(pay(), opt), 'HOLD_FOR_HUMAN_REVIEW', 'RETRY_BUDGET_USED'); assert.equal((await ledger.commitResult(won[0]!.lease!, 'paid')).ok, true); assert.equal((await ledger.commitResult(old.lease!, 'paid')).reason, 'STALE_FENCE', 'also when the receipts match');
});

test('VERIFY asks the service before anything runs again', async () => {
  const opt = (probe: Any) => ({ profile: profile({ on_expired_lease: 'VERIFY' }), probe }), stuck = async () => { const x = world(); await x.ledger.checkOrAcquire(pay(), opt(null)); x.w.time += 1100; return x.ledger; };
  let l = await stuck(); const yes = await l.checkOrAcquire(pay(), opt(async () => ({ outcome: 'APPLIED', receipt: 'r-1' }))); is(yes, 'REPLAY', 'CONFIRMED_BY_SERVICE'); assert.equal(yes.receipt, 'r-1'); is(await l.checkOrAcquire(pay(), opt(null)), 'REPLAY');
  l = await stuck(); is(await l.checkOrAcquire(pay(), opt(async () => ({ outcome: 'NOT_APPLIED' }))), 'EXECUTE', 'LEASE_TAKEN_OVER');
  for (const p of [async () => ({ outcome: 'UNKNOWN' }), async () => { throw new Error('down'); }, async () => undefined, () => new Promise(() => undefined)]) { l = await stuck(); is(await l.checkOrAcquire(pay(), opt(p)), 'HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN'); }
});

test('a late commit still counts when nobody took over', async () => {
  const { w, ledger } = world(), a = await ledger.checkOrAcquire(pay(), { profile: profile() }); w.time += 99_999; assert.equal((await ledger.commitResult(a.lease!, 'paid')).ok, true); assert.equal((await ledger.commitResult(a.lease!, 'paid')).ok, true, 'saving twice is harmless');
  assert.equal((await ledger.commitResult(a.lease!, 'other')).reason, 'ALREADY_COMPLETED_DIFFERENTLY'); assert.equal((await ledger.releaseOrFail(a.lease!, 'RETRYABLE')).reason, 'NOT_IN_FLIGHT'); is(await ledger.checkOrAcquire(pay(), { profile: profile() }), 'REPLAY');
  assert.equal((await ledger.commitResult({ ...a.lease!, lease_id: 'x', key: 'b'.repeat(64) }, 1)).reason, 'RECORD_MISSING');
});

test('failures: retry within the budget, refuse after a final one', async () => {
  const { w, ledger } = world(), opt = { profile: profile({ max_attempts: 2, retry_delay_ms: 50 }) }, go = (retry: boolean) => runOnce(ledger, pay(), async () => { throw new NothingHappened(retry, 'CARD_DECLINED'); }, opt);
  const f = await go(true); is(f, 'FAILED', 'CARD_DECLINED'); assert.equal(f.executed, false); is(await go(true), 'HOLD_FOR_HUMAN_REVIEW', 'RETRY_TOO_SOON'); w.time += 50; is(await go(true), 'FAILED'); w.time += 50; is(await go(true), 'HOLD_FOR_HUMAN_REVIEW', 'RETRY_BUDGET_USED');
  const x = world(); await runOnce(x.ledger, pay(), async () => { throw new NothingHappened(false); }, opt); const again = await x.ledger.checkOrAcquire(pay(), opt); is(again, 'CONFLICT_DENIED', 'EARLIER_ATTEMPT_REFUSED');
});

test('an unclear error or a timeout is never retried', async () => {
  for (const effect of [async () => { throw new Error('socket closed'); }, () => new Promise<never>(() => undefined)]) {
    const { ledger } = world(), opt = { profile: profile({ lease_ms: 100 }) }, r = await runOnce(ledger, pay(), effect, opt); is(r, 'HOLD_FOR_HUMAN_REVIEW', 'OUTCOME_UNKNOWN'); assert.equal(r.executed, 'unknown');
    let ran = false; is(await runOnce(ledger, pay(), async () => { ran = true; return 1; }, opt), 'HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN'); assert.equal(ran, false);
    const l = (await ledger.peek(pay(), opt)).key!; assert.equal((await ledger.resolveByHand(l, { as: 'RETRY' }, 'dana')).reason, 'LEASE_STILL_LIVE');
  }
});

test('a person can settle a held action, and the old holder stays locked out', async () => {
  for (const [as, status] of [['COMPLETED', 'REPLAY'], ['RETRY', 'EXECUTE'], ['TERMINAL', 'CONFLICT_DENIED']] as const) {
    const { w, ledger } = world(), opt = { profile: profile() }, a = await ledger.checkOrAcquire(pay(), opt); w.time += 5000;
    assert.equal((await ledger.resolveByHand(a.key!, { as: 'RETRY' }, ' ')).reason, 'NAME_MISSING'); const r = await ledger.resolveByHand(a.key!, as === 'COMPLETED' ? { as, receipt: 'seen' } : { as }, 'dana'); assert.equal(r.ok, true); assert.equal(r.record!.resolved_by, 'dana');
    assert.equal((await ledger.commitResult(a.lease!, 'late')).ok, false); is(await ledger.checkOrAcquire(pay(), opt), status);
  }
});

test('storage trouble ends in a hold and the action does not run', async () => {
  const fail = (o: Partial<LedgerStore>): LedgerStore => { const m = new MemoryStore(); return { get: k => m.get(k), insert: r => m.insert(r), replace: (r, v) => m.replace(r, v), ...o }; }, down = async (): Promise<never> => { throw new Error('down'); }, hang = () => new Promise<never>(() => undefined);
  for (const [o, reason] of [[{ get: down }, 'STORAGE_ERROR'], [{ get: hang }, 'STORAGE_ERROR'], [{ insert: down }, 'STORAGE_ERROR'], [{ insert: hang }, 'STORAGE_ERROR'], [{ insert: async () => undefined as Any }, 'LEASE_HELD_BY_ANOTHER_RUN'], [{ get: async () => ({ state: 'COMPLETED' }) }, 'LEDGER_RECORD_INVALID'], [{ get: async () => undefined }, 'LEDGER_RECORD_INVALID']] as const) {
    let ran = false; is(await runOnce(world(fail(o)).ledger, pay(), async () => { ran = true; return 1; }, { profile: profile() }), 'HOLD_FOR_HUMAN_REVIEW', reason); assert.equal(ran, false, reason);
  }
  const { ledger } = world(fail({ replace: down })), r = await runOnce(ledger, pay(), async () => 'paid', { profile: profile() }); is(r, 'HOLD_FOR_HUMAN_REVIEW', 'DONE_BUT_NOT_RECORDED'); assert.equal(r.executed, true); assert.equal(r.receipt, 'paid'); is(await ledger.checkOrAcquire(pay(), { profile: profile() }), 'HOLD_FOR_HUMAN_REVIEW');
});

test('renewing keeps a long run safe, but not after the lease ended', async () => {
  const { w, ledger } = world(), a = await ledger.checkOrAcquire(pay(), { profile: profile() }); w.time += 900; const n = await ledger.renewLease(a.lease!, 5000); assert.equal(n.ok, true); assert.equal(n.lease!.expires_at, w.time + 5000); w.time += 5000; assert.equal((await ledger.renewLease(n.lease!, 5000)).reason, 'LEASE_EXPIRED');
});

test('inside a firewall adapter, a repeat returns the saved output', async () => {
  class NotApplied extends Error {} let calls = 0, mode = 'ok'; const seen: Any[] = [];
  const inner: GuardedAdapter = { preview: async () => ({ before: null, after: 1 }), execute: async c => { calls++; seen.push(c); if (mode === 'refuse') throw new NotApplied(); if (mode === 'crash') throw new Error('?'); return { output: { id: calls }, after: 1 }; } };
  const { ledger } = world(), a = guardAdapter(inner, { ledger, tenant_id: 'acme', NotApplied, profiles: { 'payments.pay': { key_fields: ['invoice'] }, 'mail.send': {} } }), signal = new AbortController().signal;
  const call = (o: Partial<GuardedCall> = {}): GuardedCall => Object.freeze({ tool: 'payments', action: 'pay', resource: { type: 'vendor', id: 'V-1' }, args: { invoice: 'A', amount: 5 }, actor_id: 'bot', run_id: 'r1', idempotency_key: 'k-000001', ...o });
  assert.deepEqual(await a.execute(call(), signal), { output: { id: 1 }, after: 1 }); assert.deepEqual(await a.execute(call({ run_id: 'r2', idempotency_key: 'k-000002' }), signal), { output: { id: 1 } }); assert.equal(calls, 1); assert.match(seen[0].ledger_key, /^[0-9a-f]{64}$/); assert.equal(seen[0].fence, 1);
  await assert.rejects(a.execute(call({ args: { invoice: 'A', amount: 6 } }), signal), NotApplied); await assert.rejects(a.execute(call({ action: 'unlisted' }), signal), NotApplied); assert.equal(calls, 1);
  mode = 'refuse'; await assert.rejects(a.execute(call({ args: { invoice: 'B', amount: 5 } }), signal), NotApplied); mode = 'crash'; const c = call({ args: { invoice: 'C', amount: 5 } });
  for (let i = 0; i < 2; i++) await assert.rejects(a.execute(c, signal), (e: Any) => !(e instanceof NotApplied)); assert.equal(calls, 3); assert.equal((await a.preview!(call(), signal)).after, 1);
});

async function storeContract(make: () => LedgerStore): Promise<void> {
  const s = make(), { ledger, w } = world(s), opt = { profile: profile({ on_expired_lease: 'TAKEOVER', downstream_idempotent: true }) }; let runs = 0;
  const all = await Promise.all(Array.from({ length: 8 }, () => new Ledger({ store: make(), now: () => w.time, wait_ms: 2 }).checkOrAcquire(pay(), opt))); const won = all.filter(r => r.status === 'EXECUTE'); assert.equal(won.length, 1);
  w.time += 1100; const next = await ledger.checkOrAcquire(pay(), opt); is(next, 'EXECUTE', 'LEASE_TAKEN_OVER'); assert.equal((await ledger.commitResult(won[0]!.lease!, 'late')).reason, 'STALE_FENCE'); assert.equal((await ledger.commitResult(next.lease!, { id: 'é|1' })).ok, true);
  const r = await runOnce(ledger, pay(), async () => { runs++; return 0; }, opt); is(r, 'REPLAY'); assert.deepEqual(r.receipt, { id: 'é|1' }); assert.equal(runs, 0);
  const rec = await s.get(next.key!) as Any; assert.equal(await s.insert({ ...rec, version: 1 }), false); assert.equal(await s.replace({ ...rec, version: rec.version }, rec.version - 1), false); assert.equal(await s.get('f'.repeat(64)), null);
}
const temp = async (work: (dir: string) => Promise<void>): Promise<void> => { const d = mkdtempSync(join(tmpdir(), 'ilc-')); try { await work(d); } finally { rmSync(d, { recursive: true }); } };
test('store contract: memory', () => { const s = new MemoryStore(); return storeContract(() => s); });
test('store contract: files', () => temp(async d => { const f = join(d, 'l'); assert.throws(() => new FileStore(f), /LEDGER_NOT_FOUND/); new FileStore(f, { create: true }); assert.throws(() => new FileStore(f, { create: true })); await storeContract(() => new FileStore(f)); assert.ok(!readdirSync(f).some(n => n.startsWith('.tmp'))); }));
let sqlite: Any = null; try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { /* Node 20 has none */ }
test('store contract: SQLite', { skip: sqlite ? false : 'needs Node 22.13 or later' }, () => temp(async d => { const open: Any[] = [], make = (): LedgerStore => { const db = new sqlite.DatabaseSync(join(d, 'l.db')); db.exec('PRAGMA busy_timeout = 2000'); db.exec(SQL_TABLE); open.push(db); return sqliteStore(db as SqliteLike); }; await storeContract(make); open.forEach(x => x.close()); }));
test('Postgres and Redis adapters trust only a clear yes', async () => {
  const rec = { key: 'a'.repeat(64), version: 1 } as Any; for (const rows of [[], [{}, {}]]) { const s = postgresStore({ query: async () => ({ rows }) }); assert.equal(await s.insert(rec), false); assert.equal(await s.replace(rec, 1), false); }
  for (const reply of [0, null, undefined, 'OK']) { const s = redisStore({ get: async () => null, eval: async () => reply }); assert.equal(await s.insert(rec), false); assert.equal(await s.replace(rec, 1), false); }
});

test('command line: eight processes race and one wins, then commit and replay', () => temp(async d => {
  const cli = join(import.meta.dirname, '../src/cli.js'), ex = (f: string): string => join(import.meta.dirname, '../../examples', f), l = join(d, 'ledger');
  const run = (...a: string[]): Promise<{ code: number | null; out: Any }> => new Promise(ok => { const p = spawn(process.execPath, [cli, ...a, '--ledger', l, '--json'], { stdio: ['ignore', 'pipe', 'inherit'] }); let t = ''; p.stdout.on('data', x => { t += x; }); p.on('close', code => ok({ code, out: JSON.parse(t) })); });
  const base = ['--proposal', ex('proposal.json'), '--profile', ex('profile.json')]; const none = await run(...base); assert.equal(none.code, 2); assert.deepEqual(none.out.reasons, ['LEDGER_NOT_FOUND']); assert.equal((await run('init')).code, 0);
  const look = await run(...base); assert.deepEqual([look.code, look.out.would, look.out.acquired], [0, 'ACQUIRE_NEW', false]);
  const all = await Promise.all(Array.from({ length: 8 }, () => run('acquire', ...base))), won = all.filter(r => r.code === 0); assert.equal(won.length, 1); assert.ok(all.every(r => r.code === 0 || r.code === 2));
  writeFileSync(join(d, 'lease.json'), JSON.stringify(won[0]!.out)); writeFileSync(join(d, 'receipt.json'), '{"payment_id":"p-1"}'); assert.equal((await run('commit', '--lease', join(d, 'lease.json'), '--receipt', join(d, 'receipt.json'))).code, 0);
  const [replay, changed, bad, byHand] = await Promise.all([run('acquire', '--proposal', ex('proposal-replay.json'), '--profile', ex('profile.json')), run('--proposal', ex('proposal-changed-amount.json'), '--profile', ex('profile.json')), run('--wat'), run('resolve', '--key', 'a'.repeat(64), '--as', 'retry', '--by', 'x')]);
  assert.equal(replay.code, 3); assert.deepEqual(replay.out.receipt, { payment_id: 'p-1' }); assert.deepEqual([changed.code, changed.out.reasons], [1, ['PAYLOAD_CONFLICT']]); assert.equal(bad.code, 1); assert.equal(byHand.code, 1);
}));

test('canonical JSON refuses anything unclear', () => { assert.equal(canonical({ b: 1, a: -0 }), '{"a":0,"b":1}'); for (const v of [NaN, undefined, new Map(), '\ud800', { a: undefined }, JSON.parse('{"__proto__":1}')] as (Json | Any)[]) assert.throws(() => canonical(v)); });
void ({} as LedgerResult);
