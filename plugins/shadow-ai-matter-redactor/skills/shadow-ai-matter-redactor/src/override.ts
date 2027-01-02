// A signed exception for one payload, one run and one channel. It opens only the blocks it names.
import { createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import { canonical, type Override, type OverrideRequest, overrideSchema, type Policy } from "./schemas.js";

const HOUR = 3_600_000, message = (c: Override["claims"]): Buffer => Buffer.from(`shadow-ai:override:v1\n${canonical(c)}`);
export function generateApproverKeys(): { public_key: string; privateKey: KeyObject } { const k = generateKeyPairSync("ed25519"); return { public_key: k.publicKey.export({ format: "der", type: "spki" }).toString("base64"), privateKey: k.privateKey }; }
/** Runs where the approver works. The agent must never be able to read the private key. */
export function signOverride(q: OverrideRequest, o: { approver_id: string; privateKey: KeyObject; hours: number; reason: string; now?: number }): Override {
  const now = o.now ?? Date.now(); if (!(o.hours > 0 && o.hours <= q.max_hours)) throw new Error(`The policy allows at most ${q.max_hours} hours.`);
  const claims = { v: 1 as const, run_id: q.run_id, channel: q.channel, input_sha256: q.input_sha256, policy_sha256: q.policy_sha256, allows: [...q.allows].sort(), approver_id: o.approver_id, reason: o.reason.trim(), signed_at: new Date(now).toISOString(), expires_at: new Date(now + o.hours * HOUR).toISOString() };
  return overrideSchema.parse({ claims, signature: sign(null, message(claims), o.privateKey).toString("base64") });
}
export function checkOverride(raw: unknown, want: Omit<OverrideRequest, "schema" | "allows" | "max_hours">, policy: Policy, now: number): Override | null {
  const p = overrideSchema.safeParse(raw); if (!p.success) return null; const c = p.data.claims, key = Object.hasOwn(policy.approvers, c.approver_id) ? policy.approvers[c.approver_id]! : null, from = Date.parse(c.signed_at), to = Date.parse(c.expires_at);
  if (!key || c.run_id !== want.run_id || c.channel !== want.channel || c.input_sha256 !== want.input_sha256 || c.policy_sha256 !== want.policy_sha256 || from > now + 60_000 || now >= to || from >= to || to - from > policy.max_override_hours * HOUR) return null;
  try { return verify(null, message(c), createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }), Buffer.from(p.data.signature, "base64")) ? p.data : null; } catch { return null; }
}
