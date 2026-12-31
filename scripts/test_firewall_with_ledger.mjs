// Runs the built ledger inside the built firewall. Build both skills first (npm ci in each).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const at = n => new URL(`../plugins/${n}/skills/${n}/`, import.meta.url), W = at('write-authority-firewall'), L = at('idempotency-ledger-check');
const w = await import(new URL('dist/src/firewall.js', W)), l = await import(new URL('dist/src/ledger.js', L));
const load = f => JSON.parse(readFileSync(new URL(`examples/${f}`, W), 'utf8'));
const boss = w.generateApproverKeys(), policy = load('policy.json'), base = load('proposal-payment.json'); policy.approvers['finance-lead'].public_key = boss.public_key;
let calls = 0, crash = false; const ledger = new l.Ledger({ store: new l.MemoryStore(), wait_attempts: 1 });
const payments = l.guardAdapter({ preview: async c => ({ before: null, after: { paid: c.args.amount } }), execute: async c => { calls++; if (crash) throw new Error('dropped'); return { output: { id: calls }, after: { paid: c.args.amount } }; } },
  { ledger, tenant_id: 'acme', NotApplied: w.NotApplied, profiles: { 'payments.create_payment': { key_fields: ['invoice'], money_fields: [{ path: 'amount', unit: 'major', currency_path: 'currency' }], scope: 'tenant' } } });
// Each run gets a new firewall store, as after a restart, a new run ID and a new idempotency key.
async function run(n, args = {}) {
  const p = { ...base, run_id: `run-${n}`, proposal_id: `prop-${n}`, idempotency_key: `new-key-${n}`, args: { ...base.args, ...args } }, ctx = { actor_id: p.actor_id, run_id: p.run_id };
  const deps = { policy, adapters: { payments }, store: new w.MemoryStore(), audit: new w.AuditLog(new w.MemorySink()) }, ask = await w.executeWithFirewall(p, deps, ctx); assert.equal(ask.status, 'PENDING_APPROVAL');
  return w.executeWithFirewall(p, deps, { ...ctx, approvals: [w.signApproval(ask.approval, 'finance-lead', boss.privateKey)] });
}
const a = await run(1); assert.equal(a.status, 'EXECUTED'); assert.deepEqual(a.output, { id: 1 });
const b = await run(2, { amount: '1250.0' }); assert.equal(b.status, 'EXECUTED'); assert.deepEqual(b.output, { id: 1 }); assert.equal(calls, 1);
const c = await run(3, { amount: '1300.00' }); assert.deepEqual([c.status, c.executed, c.reasons], ['DENY', false, ['ADAPTER_REFUSED']]); assert.equal(calls, 1);
crash = true; const d = await run(4, { invoice: 'INV-9' }); assert.equal(d.status, 'HOLD_FOR_HUMAN_REVIEW'); assert.equal(calls, 2);
crash = false; const e = await run(5, { invoice: 'INV-9' }); assert.equal(e.status, 'HOLD_FOR_HUMAN_REVIEW'); assert.equal(calls, 2);
console.log('firewall with ledger: ok');
