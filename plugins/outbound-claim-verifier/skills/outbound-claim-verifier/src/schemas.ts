// Every shape that crosses a boundary. Unknown fields are refused, so a typing mistake cannot switch a check off.
import { createHash } from "node:crypto";
import { z } from "zod";

export const ENGINE = "outbound-claim-verifier/1.0.0";
export const CLAIM_CLASSES = ["METRIC_OR_ROI", "CLIENT_PROOF", "CAPABILITY_OR_SLA", "PRICING_OR_TERMS", "COMPLIANCE_OR_LEGAL", "TEMPORAL_ASSERTION"] as const;
export type ClaimClass = (typeof CLAIM_CLASSES)[number];
export const CHANNELS = ["cold_email", "email", "proposal", "landing_page", "pitch"] as const;
export type Channel = (typeof CHANNELS)[number];

const id = z.string().max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, "may hold letters, digits, - _ and ."), hash = z.string().regex(/^[0-9a-f]{64}$/, "must be a SHA-256 in lower case");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD").refine((d) => { const t = Date.parse(`${d}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d); }, "is not a real date");
const text = z.string().trim().min(2).max(2000).regex(/[\p{L}\p{N}]/u, "is blank"), names = z.array(z.string().trim().min(2).max(200).regex(/[\p{L}\p{N}]{2}/u, "needs two letters or digits"));
const line = z.string().max(1000).regex(/^[^\r\n\0]*$/, "must be one line"), address = z.string().max(254).regex(/^[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[^\s@<>"',;:().]{2,}$/, "must be a plain address");

export const draftSchema = z.object({
  schema: z.literal("outbound-claims/draft@1.0.0"), channel: z.enum(CHANNELS),
  subject: line.optional(), preheader: line.optional(), body: z.string().max(200_000),
  from: address.optional(), to: z.array(address).max(1000).optional(),
  /** People and companies the draft is addressed to. Their names are not client proof. */
  recipient_names: names.max(20).default([]),
  headers: z.object({ "List-Unsubscribe": line.optional(), "List-Unsubscribe-Post": line.optional(), "Reply-To": address.optional() }).strict().default({}),
}).strict();
export type Draft = z.infer<typeof draftSchema>;
export type DraftInput = z.input<typeof draftSchema>;

/** `wording` is a sentence somebody approved. It may be used word for word. `about` holds the words that name its subject. */
const fact = z.object({ wording: text, about: names.min(1) }).strict();
export type Fact = z.infer<typeof fact>;
const base = { id, status: z.enum(["approved", "draft", "revoked"]), approved_by: z.string().trim().min(2).max(200), approved_on: day, valid_until: day, /** Where the proof is kept. */ source: text, facts: z.array(fact).min(1) };
export const recordSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("case_study"), customer: z.object({ names: names.min(1), /** True only with the customer's permission. */ may_name: z.boolean(), /** How to speak of the customer without the name. */ describe_as: text.optional() }).strict() }).strict(),
  z.object({ ...base, type: z.literal("rate_card") }).strict(),
  z.object({ ...base, type: z.literal("attestation"), names: names.min(1), /** Status words that are true, such as audited or certified. */ says: names.default([]) }).strict(),
  z.object({ ...base, type: z.literal("product_spec") }).strict(),
  z.object({ ...base, type: z.literal("third_party_stat"), /** Ways to name the source. One of them must stand in the same sentence. */ cite: names.min(1) }).strict(),
]);
export type EvidenceRecord = z.infer<typeof recordSchema>;
export type RecordType = EvidenceRecord["type"];

export const registrySchema = z.object({
  schema: z.literal("outbound-claims/registry@1.0.0"), registry_id: id, expires_on: day,
  sender: z.object({ names: names.min(1), /** Addresses, phone numbers and links that may stand in a draft. */ contacts: z.array(z.string().trim().min(3).max(300)).default([]), postal_address: text.nullable() }).strict(),
  /** Tools, places and people that are no customers. */
  allowed_names: names.default([]),
  /** Names that may never leave. */
  confidential_names: names.default([]),
  /** Formats of internal numbers. Each # is a digit. */
  matter_patterns: z.array(z.string().max(60).regex(/#/, "needs a # for each digit")).default([]),
  /** Addresses, or whole domains as @example.com, that asked for no more mail. */
  suppressed: z.array(z.string().trim().min(3).max(254).regex(/@/, "needs an @")).default([]),
  records: z.array(recordSchema).min(1),
}).strict();
export type Registry = z.infer<typeof registrySchema>;

export type ClaimStatus = "GROUNDED" | "UNVERIFIED" | "FORBIDDEN_CLAIM";
export type Disposition = "APPROVED" | "NEEDS_CITATION_REWRITE" | "BLOCKED";
export type Part = "subject" | "preheader" | "body";
/** Positions in the original text of that part, as JavaScript counts them (UTF-16). */
export interface Span { part: Part; start: number; end: number }
export const CLAIM_REASONS = ["NO_EVIDENCE", "FIGURE_DIFFERS", "TERMS_DIFFER", "WRONG_SUBJECT", "NOT_ATTRIBUTED", "OPPOSITE_DIRECTION", "STRONGER_THAN_EVIDENCE", "NOT_IN_EVIDENCE", "EVIDENCE_EXPIRED", "EVIDENCE_NOT_APPROVED", "STALE_DATE", "UNKNOWN_NAME", "STATUS_WORD_NOT_APPROVED", "ABSOLUTE_GUARANTEE", "CONFIDENTIAL_NAME", "NAME_NOT_PERMITTED"] as const;
export type ClaimReason = (typeof CLAIM_REASONS)[number];
export interface Claim {
  id: string; class: ClaimClass; status: ClaimStatus; reason: ClaimReason | null; span: Span; sentence_span: Span;
  /** Null if the words themselves must not travel further, such as a leaked name. */
  text: string | null;
  evidence_id: string | null; /** An approved sentence to put in place of the whole sentence. Null: take the sentence out, or get evidence. */ suggested_rewrite: string | null; rewrite_evidence_id: string | null;
}
export const BLOCK_REASONS = ["REGISTRY_MISSING", "REGISTRY_INVALID", "REGISTRY_EXPIRED", "REGISTRY_CONFLICT", "REGISTRY_PIN_MISMATCH", "DRAFT_INVALID", "DRAFT_EMPTY", "LANGUAGE_NOT_SUPPORTED", "HTML_NOT_PLAIN", "MIXED_ALPHABETS", "PLACEHOLDER_LEFT", "MATTER_TOKEN", "PERSONAL_DATA", "OPT_OUT_MISSING", "OPT_OUT_INVALID", "POSTAL_ADDRESS_MISSING", "SENDER_NOT_APPROVED", "RECIPIENT_OPTED_OUT", "PRIVILEGE_GATE_HIT", "MATTER_REDACTOR_HIT", "HOOK_FAILED", "INTERNAL_ERROR"] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];
export interface Issue { code: BlockReason; span: Span | null; detail: string | null }

export const receiptSchema = z.object({
  schema: z.literal("outbound-claims/receipt@1.0.0"), engine: z.string(), disposition: z.enum(["APPROVED", "NEEDS_CITATION_REWRITE", "BLOCKED"]),
  draft_sha256: hash.nullable(), channel: z.enum(CHANNELS).nullable(), registry_id: id.nullable(), registry_sha256: hash.nullable(), registry_pinned: z.boolean(),
  /** False if the draft names no recipients, so nobody checked them against the opt-out list. */
  recipients_checked: z.boolean(), checked_at: z.string().datetime(), valid_until: z.string().datetime().nullable(),
  claims: z.object({ grounded: z.number().int(), unverified: z.number().int(), forbidden: z.number().int() }).strict(), evidence_ids: z.array(id), reasons: z.array(z.object({ code: z.string(), count: z.number().int() }).strict()), hooks: z.array(z.enum(["privilege-redaction-gate", "shadow-ai-matter-redactor"])),
}).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export interface Result { disposition: Disposition; claims: Claim[]; issues: Issue[]; receipt: Receipt }

export const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
export const sha256 = (v: string | Uint8Array): string => createHash("sha256").update(v).digest("hex");
/** One hash for everything that is sent: channel, subject, body, recipients and headers. */
export const draftHash = (d: DraftInput): string => sha256(`outbound-claims:draft:v1\n${canonical(draftSchema.parse(d))}`);
