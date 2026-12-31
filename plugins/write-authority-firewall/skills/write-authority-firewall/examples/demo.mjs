// Full run with a pretend payment tool and a throwaway approver key. Start it with: node examples/demo.mjs
import { readFileSync } from 'node:fs';
import { AuditLog, MemorySink, MemoryStore, executeWithFirewall, firstBrokenEvent, generateApproverKeys, signApproval } from '../dist/src/firewall.js';

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const policy = load('policy.json'), payment = load('proposal-payment.json'), overspend = load('proposal-overspend.json');
const approver = generateApproverKeys(); policy.approvers['finance-lead'].public_key = approver.public_key; // demo only: real keys stay with the approver

const paid = {}; // stands in for the payment service
const payments = {
  async preview(call) { const now = paid[call.resource.id] ?? '0.00'; return { before: { paid: now }, after: { paid: call.args.amount } }; },
  async execute(call) { paid[call.resource.id] = call.args.amount; return { output: { payment_id: 'demo-1' }, after: { paid: paid[call.resource.id] } }; },
};
const sink = new MemorySink(), deps = { policy, adapters: { payments }, store: new MemoryStore(), audit: new AuditLog(sink) };
const host = { actor_id: 'ap-agent', run_id: 'run-77' }; // from the host's own sign-in, not from the agent
const show = (title, r) => console.log(`${title.padEnd(34)} ${r.status.padEnd(18)} ran=${String(r.executed).padEnd(6)} ${r.reasons.join(', ')}`);

show('9,800.00 against a 5,000.00 limit', await executeWithFirewall(overspend, deps, host));
const first = await executeWithFirewall(payment, deps, host); show('1,250.00 with no approval', first);
const approval = signApproval(first.approval, 'finance-lead', approver.privateKey);
show('approval used for another amount', await executeWithFirewall({ ...payment, args: { ...payment.args, amount: '4999.00' } }, deps, { ...host, approvals: [approval] }));
show('1,250.00 with the approval', await executeWithFirewall(payment, deps, { ...host, approvals: [approval] }));
show('the same call again', await executeWithFirewall(payment, deps, { ...host, approvals: [approval] }));
console.log(`\naudit events: ${sink.events.length}, chain ${firstBrokenEvent(sink.events) === -1 ? 'intact' : 'BROKEN'}`);
