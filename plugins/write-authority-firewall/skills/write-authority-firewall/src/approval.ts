// Approval requests, Ed25519 signatures and their checks. A signature covers one exact payload, once.
import { createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { type ApprovalRequest, type Policy, Refusal, type SignedApproval, SignedApprovalSchema, canonical, snapshot } from './schemas.js';

const SKEW_MS = 60_000;
const message = (claims: SignedApproval['claims']): Buffer => Buffer.from(`waf:approval:v1\n${canonical(claims)}`);

export function generateApproverKeys(): { public_key: string; privateKey: KeyObject } {
  const k = generateKeyPairSync('ed25519');
  return { public_key: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), privateKey: k.privateKey };
}
/** Runs where the approver works. The private key must never be readable by the agent. */
export function signApproval(req: ApprovalRequest, approver_id: string, privateKey: KeyObject, decision: 'APPROVE' | 'REJECT' = 'APPROVE', now = Date.now()): SignedApproval {
  const claims = { v: 1 as const, approval_id: req.approval_id, payload_hash: req.payload_hash, expires_at: req.expires_at, approver_id, approver_role: req.approver_role, decision, signed_at: now };
  return { claims, signature: sign(null, message(claims), privateKey).toString('base64') };
}

export type ApprovalState = 'OPEN' | 'USED' | 'REJECTED';
export interface ApprovalLookup { get(id: string): Promise<{ request: ApprovalRequest; state: ApprovalState } | null> }
export type Verdict = { kind: 'APPROVED' | 'REJECTED' | 'NEED_MORE'; request: ApprovalRequest; approvers: string[] };

/** Throws a Refusal unless every token is genuine, current and for this exact payload. */
export async function verifyApprovals(raw: unknown[], policy: Policy, lookup: ApprovalLookup, payloadHash: string, proposalHash: string, now: () => number): Promise<Verdict> {
  if (raw.length > 10) throw new Refusal('APPROVAL_MALFORMED');
  const tokens = raw.map(t => { try { return SignedApprovalSchema.parse(snapshot(t)); } catch { throw new Refusal('APPROVAL_MALFORMED'); } });
  const id = tokens[0]?.claims.approval_id;
  if (!id || tokens.some(t => t.claims.approval_id !== id)) throw new Refusal('APPROVAL_MALFORMED');
  const found = await lookup.get(id); if (!found) throw new Refusal('APPROVAL_UNKNOWN');
  const { request: req, state } = found, people = new Set<string>(); let rejected = false;
  for (const { claims: c, signature } of tokens) {
    const who = Object.hasOwn(policy.approvers, c.approver_id) ? policy.approvers[c.approver_id] : undefined;
    if (!who) throw new Refusal('APPROVER_UNKNOWN');
    const key = createPublicKey({ key: Buffer.from(who.public_key, 'base64'), format: 'der', type: 'spki' });
    if (!verify(null, message(c), key, Buffer.from(signature, 'base64'))) throw new Refusal('APPROVAL_SIGNATURE_INVALID');
    if (c.approver_id === req.actor_id) throw new Refusal('SELF_APPROVAL');
    if (c.approver_role !== req.approver_role || !who.roles.includes(req.approver_role)) throw new Refusal('APPROVER_ROLE_MISSING');
    if (c.payload_hash !== req.payload_hash || c.expires_at !== req.expires_at) throw new Refusal('APPROVAL_PAYLOAD_MISMATCH');
    if (c.signed_at < req.issued_at - SKEW_MS || c.signed_at > now() + SKEW_MS) throw new Refusal('APPROVAL_TIME_INVALID');
    if (people.has(c.approver_id)) throw new Refusal('APPROVER_COUNTED_TWICE');
    people.add(c.approver_id); if (c.decision === 'REJECT') rejected = true;
  }
  if (state === 'USED') throw new Refusal('APPROVAL_REPLAYED');
  if (state !== 'OPEN') throw new Refusal('APPROVAL_REJECTED');
  if (!(now() < req.expires_at)) throw new Refusal('APPROVAL_EXPIRED');
  if (req.payload_hash !== payloadHash) throw req.proposal_hash === proposalHash ? new Refusal('STATE_OR_POLICY_CHANGED_SINCE_APPROVAL', 'HOLD_FOR_HUMAN_REVIEW') : new Refusal('APPROVAL_PAYLOAD_MISMATCH');
  return { kind: rejected ? 'REJECTED' : people.size < req.approvals_needed ? 'NEED_MORE' : 'APPROVED', request: req, approvers: [...people] };
}
