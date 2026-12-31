#!/usr/bin/env node
// Checks a proposal against a policy. The command line never runs a tool: it has no adapters.
// Exit codes: 0 ALLOW, 2 PENDING_APPROVAL or HOLD_FOR_HUMAN_REVIEW, 1 DENY, wrong usage or any error.
import { createPrivateKey } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ApprovalRequestSchema, PolicyError, ProposalSchema, type Json, evaluatePolicy, firstBrokenEvent, generateApproverKeys, hashOf, loadPolicy, readAuditFile, signApproval, snapshot } from './firewall.js';

const HELP = `write-authority-firewall --policy <file> --proposal <file> [--json]
    check one proposal against a policy; nothing is run
write-authority-firewall keygen --out <new private key file>
    for an approver, on their own computer; prints the public key for the policy
write-authority-firewall sign --request <file> --key <private key file> --approver <id> --out <new file>
    for an approver, in their own terminal; shows the change and asks before signing
write-authority-firewall verify-audit --file <audit.jsonl>`;
class Usage extends Error {}
const readJson = (path: string, what: string): unknown => { let t: string; try { t = readFileSync(path, 'utf8'); } catch { throw new Usage(`cannot read the ${what} file`); } try { return JSON.parse(t); } catch { throw new Usage(`the ${what} file is not valid JSON`); } };
const need = (v: string | undefined, name: string): string => { if (!v) throw new Usage(`--${name} is required; see --help`); return v; };
const saveNew = (path: string, data: string): void => { try { writeFileSync(path, data, { mode: 0o600, flag: 'wx' }); } catch { throw new Usage('cannot create the output file; choose a new name'); } };
const NOT_CHECKED = ['caller_identity', 'idempotency', 'rate_and_spend_totals', 'preview'];

function check(policyFile: string, proposalFile: string): Record<string, Json> {
  const base = { status: 'DENY', executed: false, reasons: [] as string[], tier: null, rule_id: null, proposal_hash: null, not_checked: NOT_CHECKED };
  let loaded; try { loaded = loadPolicy(readJson(policyFile, 'policy')); } catch (e) { if (e instanceof PolicyError) return { ...base, reasons: [e.code], details: e.details }; throw e; }
  const raw = readJson(proposalFile, 'proposal'); let p; try { p = ProposalSchema.parse(snapshot(raw)); } catch { return { ...base, reasons: ['PROPOSAL_MALFORMED'] }; }
  const e = evaluatePolicy(loaded.policy, p), a = e.rule?.approval, pending = e.status === 'NEEDS_APPROVAL';
  return { ...base, status: pending ? 'PENDING_APPROVAL' : e.status, reasons: e.reasons, tier: e.tier, rule_id: e.rule?.id ?? null, amount_minor: e.amount_minor, proposal_hash: hashOf('proposal', p), policy_hash: loaded.hash,
    ...(pending && a ? { approval: { approver_role: a.role, approvals_needed: a.approvals_needed, ttl_seconds: a.ttl_seconds, note: 'executeWithFirewall() issues the real request, with its payload hash and expiry, after the preview' } } : {}) };
}

async function main(argv: string[]): Promise<number> {
  const s = { type: 'string' } as const, b = { type: 'boolean' } as const; let parsed;
  try { parsed = parseArgs({ args: argv, allowPositionals: true, options: { policy: s, proposal: s, request: s, key: s, approver: s, out: s, file: s, json: b, help: b } }); } catch { throw new Usage('unknown or incomplete option; see --help'); }
  const { values: v, positionals } = parsed, command = positionals[0] ?? 'check';
  if (v.help) { console.log(HELP); return 0; }
  if (positionals.length > 1) throw new Usage('unknown command; see --help');
  if (command === 'check') {
    const r = check(need(v.policy, 'policy'), need(v.proposal, 'proposal'));
    if (v.json) console.log(JSON.stringify(r, null, 2)); else { console.log(`${String(r['status'])}${(r['reasons'] as string[]).length ? ': ' + (r['reasons'] as string[]).join(', ') : ''}`); for (const d of (r['details'] ?? []) as string[]) console.log(`- ${d}`); }
    return r['status'] === 'ALLOW' ? 0 : r['status'] === 'DENY' ? 1 : 2;
  }
  if (command === 'keygen') { const k = generateApproverKeys(); saveNew(need(v.out, 'out'), k.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string); console.log(k.public_key); return 0; }
  if (command === 'verify-audit') {
    const f = need(v.file, 'file'); if (!existsSync(f)) throw new Usage('cannot read the audit file');
    let events; try { events = readAuditFile(f); } catch { console.log('BROKEN: a line is not valid JSON'); return 1; }
    const i = firstBrokenEvent(events); console.log(i < 0 ? `OK: ${events.length} events, last hash ${events.at(-1)?.hash ?? 'none'}` : `BROKEN at event ${i}`); return i < 0 ? 0 : 1;
  }
  if (command === 'sign') {
    const parsedReq = ApprovalRequestSchema.safeParse(readJson(need(v.request, 'request'), 'request')); if (!parsedReq.success) throw new Usage('the request file is not an approval request');
    const req = parsedReq.data, approver = need(v.approver, 'approver'), out = need(v.out, 'out'), keyFile = need(v.key, 'key');
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Usage('sign needs a person at a terminal');
    if (Date.now() >= req.expires_at) throw new Usage('this request has expired');
    console.log(JSON.stringify(req, null, 2)); // JSON escapes control characters, so the text cannot disguise itself
    const io = createInterface({ input: process.stdin, output: process.stdout }), answer = (await io.question('Type APPROVE or REJECT: ')).trim(); io.close();
    if (answer !== 'APPROVE' && answer !== 'REJECT') { console.log('Nothing signed.'); return 1; }
    let key; try { key = createPrivateKey(readFileSync(keyFile)); if (key.asymmetricKeyType !== 'ed25519') throw new Error(); } catch { throw new Usage('cannot read the private key'); }
    saveNew(out, JSON.stringify(signApproval(req, approver, key, answer)) + '\n'); console.log(`Signed: ${answer}`); return 0;
  }
  throw new Usage('unknown command; see --help');
}
const args = process.argv.slice(2);
main(args).then(c => { process.exitCode = c; }, e => {
  const text = e instanceof Usage ? e.message : 'stopped by an internal error';
  if (args.includes('--json')) console.log(JSON.stringify({ status: 'DENY', executed: false, reasons: [e instanceof Usage ? 'USAGE_ERROR' : 'INTERNAL_ERROR'], message: text }, null, 2)); else console.error(`error: ${text}`);
  process.exitCode = 1;
});
