// Every shape that crosses a boundary. Results and receipts hold codes, counts and hashes, so a raw value has no field to land in.
import { createHash } from "node:crypto";
import { z } from "zod";

export const ENGINE = "shadow-ai-matter-redactor/1.0.0";
/** The last two are a safety net: contact details, and names nobody listed. */
export const ENTITY_CLASSES = ["MATTER_ID", "CLIENT_NAME", "COUNTERPARTY", "COUNSEL_INFO", "COURT_DOCKET", "TAX_OR_GOV_ID", "FINANCIAL_AMOUNT", "CONFIDENTIAL_CLAUSE", "CONTACT_INFO", "UNLISTED_NAME"] as const;
export const classSchema = z.enum(ENTITY_CLASSES);
export type EntityClass = z.infer<typeof classSchema>;
export const PREFIX: Record<EntityClass, string> = { MATTER_ID: "MATTER", CLIENT_NAME: "CLIENT", COUNTERPARTY: "PARTY", COUNSEL_INFO: "COUNSEL", COURT_DOCKET: "DOCKET", TAX_OR_GOV_ID: "GOV_ID", FINANCIAL_AMOUNT: "AMOUNT", CONFIDENTIAL_CLAUSE: "CLAUSE", CONTACT_INFO: "CONTACT", UNLISTED_NAME: "NAME" };

const id = z.string().max(60).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "may hold letters, digits, - and _"), hash = z.string().regex(/^[0-9a-f]{64}$/), time = z.string().datetime({ offset: true });
const words = z.string().trim().min(2).max(300).regex(/[\p{L}\p{N}]/u, "blank");
const name = z.union([words.transform((n) => ({ name: n, aliases: [] as string[], kind: undefined })), z.object({ name: words, aliases: z.array(words).default([]), kind: z.enum(["person", "company"]).optional() }).strict()]);
export type ListedName = { name: string; aliases: string[]; kind?: "person" | "company" | undefined };

export const policySchema = z.object({
  schema: z.literal("shadow-ai/matter-policy@1.0.0"),
  /** Every matter has a client, so an empty list is refused. */
  clients: z.array(name).min(1), counterparties: z.array(name), counsel: z.array(name),
  matter_ids: z.array(words).default([]),
  /** Number formats of the firm. Each # is a digit: HL-####-### */
  matter_patterns: z.array(z.string().max(60).regex(/#/, "needs a # for each digit")).default([]),
  /** Project names, code names and anything else that may never leave. */
  blocklist: z.array(words).default([]),
  /** Wording of your own clauses. Copies of six or more words in a row are found too. */
  clauses: z.array(z.string().trim().min(10).max(20_000)).default([]),
  /** Words that look like names and are harmless. */
  keep: z.array(words).default([]),
  unlisted_names: z.enum(["tokenize", "block"]).default("tokenize"),
  vault_minutes: z.number().positive().max(1440).default(30),
  /** People who may let a blocked payload out. */
  approvers: z.record(id, z.string().min(40).max(200)).default({}), max_override_hours: z.number().positive().max(168).default(24),
}).strict();
export type Policy = z.infer<typeof policySchema>;

export const CHANNELS = ["llm_api", "outreach"] as const;
export type Channel = (typeof CHANNELS)[number];
/** Only these two can be overridden. Everything else has to be fixed. */
export const OVERRIDABLE = ["PRIVILEGE_MARKER", "RAW_ATTACHMENT"] as const;
export const REASONS = [...OVERRIDABLE, "POLICY_MISSING", "POLICY_INVALID", "INPUT_INVALID", "INPUT_TOO_LARGE", "MIXED_ALPHABETS", "ENCODED_CONTENT", "EXISTING_TOKENS", "SENSITIVE_KEY", "UNLISTED_NAME", "RESIDUAL_MATCH", "TERM_REMAINS", "NER_FAILED", "GATE_NOT_PASSED", "GUARD_NOT_PASSED", "OVERRIDE_INVALID", "VAULT_UNAVAILABLE", "INTERNAL_ERROR"] as const;
export type Reason = (typeof REASONS)[number];

const claims = z.object({ v: z.literal(1), run_id: id, channel: z.enum(CHANNELS), input_sha256: hash, policy_sha256: hash, allows: z.array(z.enum(OVERRIDABLE)).min(1), approver_id: id, reason: z.string().trim().min(3).max(500), signed_at: time, expires_at: time }).strict();
export const overrideSchema = z.object({ claims, signature: z.string().min(80).max(100) }).strict();
export type Override = z.infer<typeof overrideSchema>;
export const overrideRequestSchema = z.object({ schema: z.literal("shadow-ai/override-request@1.0.0"), run_id: id, channel: z.enum(CHANNELS), input_sha256: hash, policy_sha256: hash, allows: z.array(z.enum(OVERRIDABLE)).min(1), max_hours: z.number().positive() }).strict();
export type OverrideRequest = z.infer<typeof overrideRequestSchema>;

/** What a local name finder returns: text copied from the input. */
export const nerSchema = z.array(z.object({ text: words, class: classSchema }).strict()).max(20_000);
export type NerHook = (text: string) => Promise<unknown>;

export interface Receipt {
  schema: "shadow-ai/receipt@1.0.0"; engine: string; run_id: string; channel: Channel; mode: "tokenize" | "strip"; risk_level: RiskLevel;
  /** Anybody with the same input can work out this hash. Keep receipts inside. */
  input_sha256: string | null; output_sha256: string | null; policy_sha256: string | null;
  entity_counts: Partial<Record<EntityClass, number>>; reasons: { code: Reason; count: number }[];
  override: { approver_id: string; allows: string[]; signed_at: string; expires_at: string } | null;
}
export type RiskLevel = "CLEAR" | "TOKENIZED" | "BLOCKED";

export const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
export const sha256 = (v: string | Uint8Array): string => createHash("sha256").update(v).digest("hex");
