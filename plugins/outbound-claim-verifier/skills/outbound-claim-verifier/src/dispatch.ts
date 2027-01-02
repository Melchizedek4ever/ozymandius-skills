// The way to the sender. A receipt alone is not enough: the sender checks the exact draft again.
import { draftHash, type DraftInput, type Receipt, receiptSchema, type Result } from "./schemas.js";
import { type VerifyOptions, verifyOutbound } from "./verifier.js";

export type ReceiptProblem = "RECEIPT_INVALID" | "NOT_APPROVED" | "DRAFT_CHANGED" | "REGISTRY_CHANGED" | "RECEIPT_EXPIRED" | "RECIPIENTS_NOT_CHECKED";
/** For a workflow step that cannot run the verifier itself. A receipt is not signed, so it must come straight from the verifier and not from an agent. */
export function checkReceipt(receipt: unknown, draft: DraftInput, want: { registry_sha256: string; now?: number }): { ok: true } | { ok: false; problem: ReceiptProblem } {
  const p = receiptSchema.safeParse(receipt), no = (problem: ReceiptProblem): { ok: false; problem: ReceiptProblem } => ({ ok: false, problem }); if (!p.success) return no("RECEIPT_INVALID"); const r: Receipt = p.data, now = want.now ?? Date.now();
  if (r.disposition !== "APPROVED" || r.claims.unverified || r.claims.forbidden || r.reasons.length) return no("NOT_APPROVED"); let sha: string; try { sha = draftHash(draft); } catch { return no("DRAFT_CHANGED"); }
  if (r.draft_sha256 !== sha) return no("DRAFT_CHANGED"); if (r.registry_sha256 !== want.registry_sha256) return no("REGISTRY_CHANGED"); if (!r.valid_until || now >= Date.parse(r.valid_until) || Date.parse(r.checked_at) > now + 60_000) return no("RECEIPT_EXPIRED");
  return /email/.test(r.channel ?? "") && !r.recipients_checked ? no("RECIPIENTS_NOT_CHECKED") : { ok: true };
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface SendCall { args: { readonly [k: string]: Json }; idempotency_key: string | null }
export interface GuardedSenderOptions extends Omit<VerifyOptions, "pin"> { pin: string; /** Sends exactly this draft. Hand idempotency_key on to the service. */ send(draft: DraftInput, call: SendCall, signal: AbortSignal): Promise<Json>; /** The NotApplied class of write-authority-firewall: nothing was sent. */ NotApplied: new () => Error }
/** An adapter for write-authority-firewall. Arguments of the call: `draft` and `draft_sha256`. It verifies twice: before approval, and right before sending. */
export function guardedSender(o: GuardedSenderOptions): { preview(call: SendCall): Promise<{ before: Json; after: Json }>; execute(call: SendCall, signal: AbortSignal): Promise<{ output: Json; after: Json }> } {
  const check = async (call: SendCall): Promise<{ draft: DraftInput; state: Json }> => {
    const draft = call.args["draft"] as unknown as DraftInput, r: Result = await verifyOutbound(draft, o), e = r.receipt;
    if (r.disposition !== "APPROVED" || e.draft_sha256 !== call.args["draft_sha256"] || (/email/.test(e.channel!) && !e.recipients_checked)) throw new Error("This draft is not approved.");
    return { draft, state: { sent: true, draft_sha256: e.draft_sha256, channel: e.channel, recipients: draft.to?.length ?? 0, registry_sha256: e.registry_sha256 } };
  };
  return {
    async preview(call) { return { before: { sent: false }, after: (await check(call)).state }; },
    async execute(call, signal) { let c; try { c = await check(call); } catch { throw new o.NotApplied(); } return { output: await o.send(c.draft, call, signal), after: c.state }; },
  };
}
