import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ApprovalRequest, AuditLog, type FirewallResult, type Json, MemorySink, MemoryStore, NotApplied, type SignedApproval, type ToolAdapter, type TrustedContext, canonical, executeWithFirewall, firstBrokenEvent, generateApproverKeys, loadPolicy, openAuditFile, payloadFloor, readAuditFile, signApproval, tierFloor } from '../src/firewall.js';

const dana = generateApproverKeys(), lee = generateApproverKeys(), guest = generateApproverKeys();
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- tests build broken input on purpose
const caps = { per_run: 5, per_actor: { count: 20, window_seconds: 3600 } };
const makePolicy = (): Any => ({
  version: 1, policy_id: 'test',
  actors: { 'ap-bot': { roles: ['ap'] }, 'support-bot': { roles: ['support'] } },
  approvers: { dana: { roles: ['finance', 'admin'], public_key: dana.public_key }, lee: { roles: ['admin'], public_key: lee.public_key }, guest: { roles: ['viewer'], public_key: guest.public_key } },
  rules: [
    { id: 'pay', tool: 'payments', actions: ['create_payment', 'pay'], roles: ['ap'], tier: 'HIGH_RISK_WRITE', resource: { type: 'vendor', ids: ['V-*'], id_arg: 'vendor_id' }, allowed_args: ['vendor_id', 'amount', 'currency', 'iban', 'lines.*.sku'], amount: { path: 'amount', unit: 'major', currency_path: 'currency' }, limits: caps, spend: { currency: 'USD', max_per_call_minor: 100_000, max_per_run_minor: 150_000, max_per_actor: { minor: 200_000, window_seconds: 86_400 } }, approval: { role: 'finance', ttl_seconds: 600 }, redact: ['iban'], timeout_ms: 60 },
    { id: 'crm', tool: 'crm', actions: ['update_contact'], roles: ['support', 'ap'], tier: 'LOW_RISK_WRITE', resource: { type: 'contact', ids: ['*'] }, allowed_args: ['name', 'owner', 'api_key'], limits: { per_run: 2, per_actor: { count: 3, window_seconds: 60 } }, approval: { role: 'admin', ttl_seconds: 600 }, anomalies: [{ code: 'NEW_OWNER', path: 'owner', op: 'not_in', value: ['sam'] }], timeout_ms: 60 },
    { id: 'drop', tool: 'crm', actions: ['delete_contact'], roles: ['support'], tier: 'DESTRUCTIVE', resource: { type: 'contact', ids: ['C-*'] }, allowed_args: [], limits: caps, approval: { role: 'admin', ttl_seconds: 600, approvals_needed: 2 }, timeout_ms: 60 },
    { id: 'read-db', tool: 'db', actions: ['query'], roles: ['ap'], tier: 'READ', resource: { type: 'table', ids: ['*'] }, allowed_args: ['sql'], timeout_ms: 60 },
  ],
});
const proposal = (o: Any = {}): Any => ({ schema_version: 1, proposal_id: 'p-1', run_id: 'run-1', actor_id: 'ap-bot', tool: 'payments', action: 'create_payment', resource: { type: 'vendor', id: 'V-1' }, args: { vendor_id: 'V-1', amount: '250.00', currency: 'USD', iban: 'DE00SECRET' }, idempotency_key: 'invoice-0001', ...o });
const contact = (o: Any = {}): Any => proposal({ actor_id: 'support-bot', tool: 'crm', action: 'update_contact', resource: { type: 'contact', id: 'C-1' }, args: { name: 'New', owner: 'sam' }, ...o });

function world(over: { policy?: Any; adapter?: Partial<ToolAdapter>; store?: MemoryStore; audit?: AuditLog } = {}) {
  const w = {
    calls: 0, time: 1_800_000_000_000, before: { paid: 0, iban: 'old' } as Json, sink: new MemorySink(), store: over.store ?? new MemoryStore(), policy: over.policy ?? makePolicy(),
    run: (p: unknown, ctx: Partial<TrustedContext> = {}): Promise<FirewallResult> => executeWithFirewall(p, { policy: w.policy, adapters: { payments: adapter, crm: adapter, db: adapter }, store: w.store, audit, now: () => w.time, state_timeout_ms: 40 },
      { actor_id: (p as Any)?.actor_id ?? 'ap-bot', run_id: (p as Any)?.run_id ?? 'run-1', ...ctx }),
  };
  const audit = over.audit ?? new AuditLog(w.sink);
  const adapter: ToolAdapter = { preview: async c => ({ before: w.before, after: { ...(w.before as object), ...c.args } }), execute: async () => { w.calls++; return { output: { ok: w.calls } }; }, ...over.adapter };
  return w;
}
const ok = (r: ApprovalRequest | null, at: number, who = 'dana', key: KeyObject = dana.privateKey, decision: 'APPROVE' | 'REJECT' = 'APPROVE'): SignedApproval => signApproval(r!, who, key, decision, at);
const is = (r: FirewallResult, status: string, reason?: string): void => { assert.equal(r.status, status, r.reasons.join()); if (reason) assert.ok(r.reasons.includes(reason), `${reason} not in ${r.reasons.join()}`); };

test('a high-risk write waits for a signed approval, then runs once', async () => {
  const w = world(), first = await w.run(proposal());
  is(first, 'PENDING_APPROVAL', 'TIER_HIGH_RISK_WRITE'); assert.equal(w.calls, 0); assert.equal(first.executed, false);
  const req = first.approval!;
  assert.match(req.payload_hash, /^[0-9a-f]{64}$/); assert.equal(req.expires_at - req.issued_at, 600_000); assert.equal(req.approver_role, 'finance');
  assert.equal((await w.run(proposal())).approval!.approval_id, req.approval_id, 'asking twice reuses the request');
  const done = await w.run(proposal(), { approvals: [ok(req, w.time)] }); is(done, 'EXECUTED'); assert.equal(w.calls, 1); assert.deepEqual(done.output, { ok: 1 });
  const again = await w.run(proposal(), { approvals: [ok(req, w.time)] }); is(again, 'ALREADY_EXECUTED'); assert.equal(again.executed, false); assert.equal(w.calls, 1);
});

test('secrets stay out of the request and the audit trail', async () => {
  const w = world(), r = await w.run(proposal()); await w.run(proposal(), { approvals: [ok(r.approval, w.time)] });
  const text = JSON.stringify([r, w.sink.events]); assert.ok(!text.includes('DE00SECRET')); assert.ok(r.approval!.redacted.includes('iban'));
  assert.ok(r.diff.some(d => d.path === 'iban' && d.after === '[REDACTED]'), 'the change itself is still visible');
  const c = await w.run(contact({ args: { name: 'x', owner: 'sam', api_key: 'sk-live-1' } })); is(c, 'EXECUTED'); assert.ok(!JSON.stringify(w.sink.events).includes('sk-live-1'));
});

test('privilege escalation attempts are refused', async () => {
  const w = world(), deny = async (p: Any, reason: string, ctx = {}): Promise<void> => is(await w.run(p, ctx), 'DENY', reason);
  await deny(proposal({ actor_id: 'support-bot' }), 'ROLE_NOT_ALLOWED');
  await deny(proposal(), 'ACTOR_MISMATCH', { actor_id: 'support-bot' });
  await deny(proposal({ run_id: 'run-9' }), 'RUN_MISMATCH', { run_id: 'run-1' });
  await deny(proposal({ actor_id: 'root' }), 'ACTOR_NOT_ALLOWED'); await deny(proposal({ actor_id: 'toString' }), 'ACTOR_NOT_ALLOWED');
  await deny(proposal({ roles: ['admin'] }), 'PROPOSAL_MALFORMED');
  await deny(proposal({ tool: 'Payments' }), 'PROPOSAL_MALFORMED'); await deny(proposal({ action: 'p\u0430y' }), 'PROPOSAL_MALFORMED');
  await deny(proposal({ action: 'refund' }), 'NO_MATCHING_RULE'); await deny(proposal({ resource: { type: 'vendor', id: 'X-1' } }), 'NO_MATCHING_RULE');
  await deny(proposal({ resource: { type: 'vendor', id: 'V-2' } }), 'RESOURCE_MISMATCH');
  await deny(proposal({ args: { ...proposal().args, admin: true } }), 'ARGUMENT_NOT_ALLOWED'); await deny(proposal({ args: { ...proposal().args, iban: { x: 1 } } }), 'ARGUMENT_NOT_ALLOWED');
  await deny(contact({ declared_tier: 'DESTRUCTIVE' }), 'TIER_EXCEEDS_RULE');
  for (const sql of ['DELETE FROM users', 'select 1; drop table x', 'WITH a AS (UPDATE t SET x=1 RETURNING *) SELECT * FROM a', 'SELECT * INTO y FROM x', '/*!50000 DELETE */ FROM t'])
    await deny(proposal({ tool: 'db', action: 'query', resource: { type: 'table', id: 'users' }, args: { sql } }), 'TIER_EXCEEDS_RULE');
  assert.equal(w.calls, 0);
  is(await w.run(proposal({ tool: 'db', action: 'query', resource: { type: 'table', id: 'users' }, args: { sql: 'SELECT id, deleted_at FROM users' }, idempotency_key: undefined })), 'DENY', 'PROPOSAL_MALFORMED');
  const { idempotency_key: _, ...read } = proposal({ tool: 'db', action: 'query', resource: { type: 'table', id: 'users' }, args: { sql: 'SELECT id, deleted_at FROM users' } }); is(await w.run(read), 'EXECUTED');
});

test('tier floors catch risky names and payloads', () => {
  assert.equal(tierFloor('delete_contact'), 'DESTRUCTIVE'); assert.equal(tierFloor('grant_role'), 'HIGH_RISK_WRITE'); assert.equal(tierFloor('create_draft'), 'DRAFT'); assert.equal(tierFloor('send_draft'), 'LOW_RISK_WRITE'); assert.equal(tierFloor('list_contacts'), 'READ');
  assert.equal(payloadFloor({ method: 'delete' }), 'DESTRUCTIVE'); assert.equal(payloadFloor({ query: 'mutation Pay { pay }' }), 'HIGH_RISK_WRITE'); assert.equal(payloadFloor({ query: 'please call John about an update' }), 'READ');
});

test('forged, borrowed and altered approvals are refused', async () => {
  const w = world(), req = (await w.run(proposal())).approval!, t = w.time;
  const deny = async (approvals: unknown[], reason: string, p = proposal()): Promise<void> => is(await w.run(p, { approvals }), 'DENY', reason);
  await deny([ok(req, t, 'dana', guest.privateKey)], 'APPROVAL_SIGNATURE_INVALID');
  await deny([ok(req, t, 'guest', guest.privateKey)], 'APPROVER_ROLE_MISSING');
  await deny([ok(req, t, 'ap-bot', guest.privateKey)], 'APPROVER_UNKNOWN');
  await deny([{ ...ok(req, t), claims: { ...ok(req, t).claims, expires_at: t + 9e9 } }], 'APPROVAL_SIGNATURE_INVALID');
  await deny([ok({ ...req, expires_at: t + 9e9 }, t)], 'APPROVAL_PAYLOAD_MISMATCH');
  await deny([ok({ ...req, approval_id: 'made-up' }, t)], 'APPROVAL_UNKNOWN');
  await deny([ok(req, t + 3_600_000)], 'APPROVAL_TIME_INVALID'); await deny(['yes'], 'APPROVAL_MALFORMED'); await deny([{}], 'APPROVAL_MALFORMED');
  await deny([ok(req, t)], 'APPROVAL_PAYLOAD_MISMATCH', proposal({ args: { ...proposal().args, amount: '999.00' } }));
  await deny([ok(req, t)], 'APPROVAL_PAYLOAD_MISMATCH', proposal({ idempotency_key: 'invoice-0002' }));
  assert.equal(w.calls, 0);
});

test('expired and replayed approvals are refused', async () => {
  const w = world(), req = (await w.run(proposal())).approval!, token = ok(req, w.time);
  w.time += 600_000; is(await w.run(proposal(), { approvals: [token] }), 'DENY', 'APPROVAL_EXPIRED');
  const fresh = (await w.run(proposal())).approval!; assert.notEqual(fresh.approval_id, req.approval_id);
  let fail = true; const w2 = world({ adapter: { execute: async () => { if (fail) throw new NotApplied(); w2.calls++; return { output: null }; } } });
  const r2 = (await w2.run(proposal())).approval, t2 = ok(r2, w2.time);
  const refused = await w2.run(proposal(), { approvals: [t2] }); is(refused, 'DENY', 'ADAPTER_REFUSED'); assert.equal(refused.executed, false);
  fail = false; is(await w2.run(proposal(), { approvals: [t2] }), 'DENY', 'APPROVAL_REPLAYED'); assert.equal(w2.calls, 0);
});

test('two calls racing with one approval run the tool once', async () => {
  const w = world(), token = ok((await w.run(proposal())).approval, w.time);
  const all = await Promise.all([1, 2, 3].map(() => w.run(proposal(), { approvals: [token] })));
  assert.equal(all.filter(r => r.status === 'EXECUTED').length, 1); assert.equal(w.calls, 1);
});

test('a rejection sticks, and two approvers means two people', async () => {
  const w = world(), req = (await w.run(proposal())).approval;
  is(await w.run(proposal(), { approvals: [ok(req, w.time, 'dana', dana.privateKey, 'REJECT')] }), 'DENY', 'APPROVAL_REJECTED');
  is(await w.run(proposal(), { approvals: [ok(req, w.time)] }), 'DENY', 'APPROVAL_REJECTED'); is(await w.run(proposal()), 'DENY', 'APPROVAL_REJECTED');
  const del = contact({ action: 'delete_contact', args: {} }), d = (await w.run(del)).approval, a = ok(d, w.time), b = ok(d, w.time, 'lee', lee.privateKey);
  is(await w.run(del, { approvals: [a] }), 'PENDING_APPROVAL', 'MORE_APPROVALS_NEEDED'); is(await w.run(del, { approvals: [a, a] }), 'DENY', 'APPROVER_COUNTED_TWICE'); assert.equal(w.calls, 0);
  is(await w.run(del, { approvals: [a, b] }), 'EXECUTED');
});

test('an approval lapses when the data or the policy changes', async () => {
  const w = world(), token = ok((await w.run(proposal())).approval, w.time);
  w.before = { paid: 250, iban: 'old' }; is(await w.run(proposal(), { approvals: [token] }), 'HOLD_FOR_HUMAN_REVIEW', 'STATE_OR_POLICY_CHANGED_SINCE_APPROVAL');
  w.before = { paid: 0, iban: 'old' }; w.policy.rules[0].limits.per_run = 4; is(await w.run(proposal(), { approvals: [token] }), 'HOLD_FOR_HUMAN_REVIEW', 'STATE_OR_POLICY_CHANGED_SINCE_APPROVAL'); assert.equal(w.calls, 0);
});

test('spend ceilings hold per call, per run and per actor', async () => {
  const w = world(), pay = async (amount: Json, key: string, run = 'run-1'): Promise<FirewallResult> => {
    const p = proposal({ run_id: run, idempotency_key: key, args: { ...proposal().args, amount } }), r = await w.run(p); return r.approval ? w.run(p, { approvals: [ok(r.approval, w.time)] }) : r; };
  is(await pay('1000.01', 'key-00001'), 'DENY', 'SPEND_LIMIT_CALL'); is(await pay('1000.00', 'key-00002'), 'EXECUTED');
  is(await pay('500.01', 'key-00003'), 'DENY', 'SPEND_LIMIT_RUN'); is(await pay('500.00', 'key-00004'), 'EXECUTED');
  is(await pay('500.01', 'key-00005', 'run-2'), 'DENY', 'SPEND_LIMIT_ACTOR'); is(await pay(500, 'key-00006', 'run-2'), 'EXECUTED');
  for (const bad of ['-5', '1e3', '10.001', '1,000', '', null, true, ' 5', 'NaN']) is(await pay(bad, 'key-00007', 'run-3'), 'DENY', 'AMOUNT_INVALID');
  is(await w.run(proposal({ args: { vendor_id: 'V-1', currency: 'USD' } })), 'DENY', 'AMOUNT_MISSING'); is(await w.run(proposal({ args: { ...proposal().args, currency: 'KWD' } })), 'DENY', 'CURRENCY_NOT_ALLOWED');
  is(await w.run(proposal({ args: { vendor_id: 'V-1', amount: '5' } })), 'DENY', 'CURRENCY_NOT_CHECKABLE'); assert.equal(w.calls, 3);
});

test('approvals collected in parallel cannot break a ceiling together', async () => {
  const w = world(), ps = ['a', 'b'].map(k => proposal({ idempotency_key: `parallel-${k}`, args: { ...proposal().args, amount: '1000.00' } }));
  const tokens: SignedApproval[] = []; for (const p of ps) tokens.push(ok((await w.run(p)).approval, w.time));
  const out = await Promise.all(ps.map((p, i) => w.run(p, { approvals: [tokens[i]] }))); assert.deepEqual(out.map(r => r.status).sort(), ['DENY', 'EXECUTED']); assert.equal(w.calls, 1);
});

test('rate caps, anomalies and idempotency keys', async () => {
  const w = world(), go = (n: number, run = 'run-1', args: Any = { name: 'x', owner: 'sam' }) => w.run(contact({ idempotency_key: `contact-${n}`, run_id: run, args }));
  is(await go(1), 'EXECUTED'); is(await go(1, 'run-1', { name: 'y', owner: 'sam' }), 'DENY', 'IDEMPOTENCY_KEY_REUSED');
  is(await go(2), 'EXECUTED'); is(await go(3), 'DENY', 'RATE_LIMIT_RUN'); is(await go(4, 'run-2'), 'EXECUTED'); is(await go(5, 'run-3'), 'DENY', 'RATE_LIMIT_ACTOR');
  w.time += 60_001; is(await go(6, 'run-4', { owner: 'mallory' }), 'PENDING_APPROVAL', 'ANOMALY_NEW_OWNER'); is(await go(7, 'run-4', { name: 'x' }), 'PENDING_APPROVAL', 'ANOMALY_NEW_OWNER');
  const { idempotency_key: _, ...bare } = contact(); is(await w.run(bare), 'DENY', 'IDEMPOTENCY_KEY_MISSING'); assert.equal(w.calls, 3);
});

test('a dry run shows the change and touches nothing', async () => {
  const w = world(), r = await w.run(proposal(), { dry_run: true }); is(r, 'PREVIEW', 'WOULD_NEED_APPROVAL'); assert.ok(r.diff.some(d => d.path === 'amount' && d.after === '250.00')); assert.equal(r.approval, null); assert.equal(w.calls, 0);
});

test('a timeout or error leaves the outcome unknown and blocks a retry', async () => {
  for (const [execute, code] of [[() => new Promise<never>(() => undefined), 'ADAPTER_TIMEOUT'], [async () => { throw new Error('socket closed: secret'); }, 'ADAPTER_ERROR']] as const) {
    let n = 0; const w = world({ adapter: { execute: () => { n++; return execute(); } } }), r = await w.run(contact()); is(r, 'HOLD_FOR_HUMAN_REVIEW', code); assert.equal(r.executed, 'unknown'); assert.ok(!JSON.stringify(r).includes('secret'));
    is(await w.run(contact()), 'HOLD_FOR_HUMAN_REVIEW', 'EARLIER_OUTCOME_UNKNOWN'); assert.equal(n, 1);
  }
  const p = world({ adapter: { preview: () => new Promise<never>(() => undefined) } }); is(await p.run(contact()), 'HOLD_FOR_HUMAN_REVIEW', 'PREVIEW_TIMEOUT'); assert.equal(p.calls, 0);
});

test('broken parts stop the call', async () => {
  for (const raw of [null, 'pay', [], {}, proposal({ args: { a: undefined } }), proposal({ args: { when: new Date() } }), proposal({ args: JSON.parse('{"__proto__":{"x":1}}') }), proposal({ args: { big: 2 ** 60 } })]) is(await world().run(raw), 'DENY', 'PROPOSAL_MALFORMED');
  is(await world({ policy: { version: 1 } }).run(proposal()), 'DENY', 'POLICY_INVALID'); is(await world({ policy: { ...makePolicy(), default: 'ALLOW' } }).run(proposal()), 'DENY', 'POLICY_INVALID');
  const hold = makePolicy(); hold.default = 'HOLD_FOR_HUMAN_REVIEW'; is(await world({ policy: hold }).run(proposal({ action: 'refund' })), 'HOLD_FOR_HUMAN_REVIEW', 'NO_MATCHING_RULE');
  const noAudit = world({ audit: new AuditLog({ append: async () => { throw new Error('disk full'); } }) }); is(await noAudit.run(contact()), 'DENY', 'AUDIT_UNAVAILABLE'); assert.equal(noAudit.calls, 0);
  for (const m of ['lookup', 'room', 'reserve'] as const) { const store = new MemoryStore(); (store as Any)[m] = async () => { throw new Error('down'); }; const w = world({ store }); is(await w.run(contact()), 'HOLD_FOR_HUMAN_REVIEW', 'INTERNAL_ERROR'); assert.equal(w.calls, 0); }
  const slow = new MemoryStore(); slow.lookup = () => new Promise<never>(() => undefined); is(await world({ store: slow }).run(contact()), 'HOLD_FOR_HUMAN_REVIEW', 'STATE_STORE_TIMEOUT');
  const lost = new MemoryStore(); lost.settle = async () => { throw new Error('down'); }; const r = await world({ store: lost }).run(contact()); is(r, 'HOLD_FOR_HUMAN_REVIEW', 'STATE_WRITE_FAILED'); assert.equal(r.executed, true);
  const w = world(); const bare: Any = world(); const none = await executeWithFirewall(contact(), { policy: bare.policy, adapters: {}, store: w.store, audit: new AuditLog(w.sink) }, { actor_id: 'support-bot', run_id: 'run-1' }); is(none, 'DENY', 'NO_ADAPTER');
  is(await world({ adapter: { execute: async () => ({ output: null, after: { surprise: 1 } }) } }).run(contact()), 'HOLD_FOR_HUMAN_REVIEW', 'RESULT_DIFFERS_FROM_PREVIEW');
});

test('changing the proposal during the call has no effect', async () => {
  const p = contact(); let got: Any; const w = world({ adapter: { preview: async () => { p.args.name = 'swapped'; return { before: null, after: { a: 1 } }; }, execute: async c => { got = c; return { output: null }; } } });
  is(await w.run(p), 'EXECUTED'); assert.equal(got.args.name, 'New'); assert.throws(() => { got.args.name = 'x'; });
});

test('unsafe policies do not load', () => {
  const bad: [string, (p: Any) => void][] = [
    ['needs an approval block', p => delete p.rules[0].approval], ['needs limits', p => delete p.rules[0].limits], ['needs both amount and spend', p => delete p.rules[0].spend],
    ['the name says DESTRUCTIVE', p => { p.rules[2].tier = 'HIGH_RISK_WRITE'; }], ['may not cover every resource', p => { p.rules[2].resource.ids = ['*']; }], ['needs 2 approver(s)', p => { p.approvers.lee.roles = ['finance']; }],
    ['shares a key', p => { p.approvers.lee.public_key = dana.public_key; }], ['is also an actor', p => { p.actors.dana = { roles: ['ap'] }; }], ['no valid Ed25519', p => { p.approvers.lee.public_key = 'AAAA'; }], ['defined twice', p => { p.rules[1].id = 'pay'; }],
    ['Unrecognized key', p => { p.rules[0].aproval = 1; }]];
  for (const [text, change] of bad) { const p = makePolicy(); change(p); assert.throws(() => loadPolicy(p), (e: Any) => e.details.some((d: string) => d.includes(text)) || assert.fail(`${text}: ${e.details}`)); }
});

test('two matching rules, or an amount no rule covers, are refused', async () => {
  const p = makePolicy(); p.rules.push({ ...p.rules[1], id: 'crm-2' }); is(await world({ policy: p }).run(contact()), 'DENY', 'AMBIGUOUS_RULES');
  const q = makePolicy(); q.rules[1].allowed_args.push('totalPrice'); is(await world({ policy: q }).run(contact({ args: { name: 'x', owner: 'sam', totalPrice: 9 } })), 'DENY', 'AMOUNT_NOT_COVERED_BY_RULE');
});

test('the audit trail shows edits, survives a restart and is written in order', async () => {
  const w = world(); await Promise.all([1, 2].map(n => w.run(contact({ idempotency_key: `contact-${n}` })))); await w.run(null);
  const e = w.sink.events; assert.equal(firstBrokenEvent(e), -1); assert.equal(e.filter(x => x.type === 'INTENT').length, 2); assert.ok(Object.isFrozen(e[0]!.data));
  const edited = structuredClone(e) as Any; edited[1].data.actor_id = 'someone'; assert.equal(firstBrokenEvent(edited), 1); assert.equal(firstBrokenEvent(e.filter((_, i) => i !== 1)), 1);
  const dir = mkdtempSync(join(tmpdir(), 'waf-')); try {
    const f = join(dir, 'audit.jsonl'); await openAuditFile(f).record('INTENT', { a: 1 }, 1); await openAuditFile(f).record('OUTCOME', { b: 'ü' }, 2); assert.equal(readAuditFile(f).length, 2); assert.equal(firstBrokenEvent(readAuditFile(f)), -1);
    writeFileSync(f, readFileSync(f, 'utf8').replace('"a":1', '"a":2')); assert.throws(() => openAuditFile(f));
  } finally { rmSync(dir, { recursive: true }); }
});

test('canonical JSON ignores key order and nothing else', () => { assert.equal(canonical({ b: 1, a: [1, 'x'] }), canonical({ a: [1, 'x'], b: 1 })); assert.notEqual(canonical({ a: 1 }), canonical({ a: '1' })); });

test('command line: exit codes and JSON for the example files and for bad input', () => {
  const cli = join(import.meta.dirname, '../src/cli.js'), ex = (f: string): string => join(import.meta.dirname, '../../examples', f), run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { encoding: 'utf8' });
  const check = (f: string) => { const r = run('--policy', ex('policy.json'), '--proposal', ex(f), '--json'); return [r.status, JSON.parse(r.stdout).status, JSON.parse(r.stdout).executed]; };
  assert.deepEqual(check('proposal-update.json'), [0, 'ALLOW', false]); assert.deepEqual(check('proposal-payment.json'), [2, 'PENDING_APPROVAL', false]); assert.deepEqual(check('proposal-overspend.json'), [1, 'DENY', false]);
  const bad = run('--policy', ex('missing.json'), '--proposal', ex('proposal-update.json'), '--json'); assert.equal(bad.status, 1); assert.equal(JSON.parse(bad.stdout).status, 'DENY');
  assert.equal(run('--wat').status, 1); assert.equal(run('--help').status, 0);
  const signing = run('sign', '--request', ex('policy.json'), '--key', 'k', '--approver', 'dana', '--out', 'x'); assert.equal(signing.status, 1);
});
