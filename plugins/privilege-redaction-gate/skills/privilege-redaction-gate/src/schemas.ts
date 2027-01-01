// Every shape that crosses a boundary. The receipt schema holds only enums, counts, hashes and versions,
// so a raw value has no field to land in.
import { z } from 'zod';

export const ENGINE_VERSION = '1.0.0';
export const DETECTOR_VERSIONS = { identifiers: '1.0.0', financial: '1.0.0', contact: '1.0.0', matters: '1.0.0', names: '1.0.0', metadata: '1.0.0' } as const;

export const ModeSchema = z.enum(['strict', 'balanced']);
export type Mode = z.infer<typeof ModeSchema>;
export const StatusSchema = z.enum(['PASS', 'HOLD_FOR_HUMAN_REVIEW', 'FAIL']);
export type Status = z.infer<typeof StatusSchema>;

export const EntityTypeSchema = z.enum([
  'CLIENT', 'COUNSEL', 'PARTY', 'PERSON', 'ORG', 'MATTER', 'SSN', 'EIN', 'PASSPORT', 'DRIVER_LICENSE', 'BAR_NUMBER', 'DOB',
  'PHONE', 'EMAIL', 'ADDRESS', 'BANK_ACCOUNT', 'ROUTING', 'IBAN', 'SWIFT', 'CARD', 'CRYPTO', 'ID_NUMBER', 'NUMBER', 'CUSTOM',
]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const ReasonSchema = z.enum([
  // hold
  'possible_unlisted_name', 'label_without_value', 'image_without_ocr', 'page_without_text', 'unread_content', 'unreadable_text', 'no_text',
  'metadata_strip_failed', 'password_protected', 'ner_failed', 'ocr_failed', 'existing_tokens', 'residual_match', 'low_confidence',
  // fail
  'corrupt_file', 'unsupported_file', 'too_large', 'internal_error',
]);
export type Reason = z.infer<typeof ReasonSchema>;

const words = z.string().max(500).regex(/[\p{L}\p{N}]/u, 'blank');
/** Same rules file as the legal-document-redaction skill, plus `role` on a name. */
export const RulesSchema = z.strictObject({
  mode: z.enum(['full', 'court']).optional(), // accepted for old files; this gate always redacts in full
  names: z.array(z.union([words, z.strictObject({
    name: words, aliases: z.array(words).default([]), kind: z.enum(['person', 'company']).default('person'),
    role: z.enum(['client', 'counsel', 'party', 'other']).default('other'), as: z.string().optional(), minor: z.boolean().optional(),
  })])).default([]),
  matter_codes: z.array(z.string().max(100).regex(/#/, 'needs a # for each digit')).default([]),
  keywords: z.array(words).default([]),
  extra: z.array(z.union([words, z.strictObject({ text: words, type: z.string().optional() })])).default([]),
  keep: z.array(words).default([]),
  // Item ids belong to the other skill's scan. Ignoring them would leave text in, so a filled list is refused.
  redact_ids: z.array(z.string()).max(0, 'not supported here: put the text in "extra"').default([]),
  keep_ids: z.array(z.string()).max(0, 'not supported here: put the text in "keep"').default([]),
});
export type Rules = z.infer<typeof RulesSchema>;

/** What a local NER hook returns: strings copied from the text, so offsets in other languages cannot drift. */
export const NerResultSchema = z.array(z.strictObject({
  text: words, type: z.enum(['CLIENT', 'COUNSEL', 'PARTY', 'PERSON', 'ORG', 'ADDRESS', 'MATTER', 'CUSTOM']), confidence: z.number().min(0).max(1).default(0.8),
})).max(20000);
export type NerHook = (text: string) => Promise<unknown>;

export interface OcrRequest { kind: 'image' | 'pdf_page' | 'docx_image'; page?: number; bytes: Uint8Array }
/** Return the text in the image ('' if you checked and it has none), or null if it was not read. */
export type OcrHook = (request: OcrRequest) => Promise<string | null>;

const count = z.number().int().nonnegative();
export const ReceiptSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  doc_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  status: StatusSchema,
  mode: ModeSchema,
  input_kind: z.enum(['text', 'docx', 'pdf', 'jpeg', 'png', 'unknown']),
  confidence_score: z.number().min(0).max(1),
  confidence_threshold: z.number().min(0).max(1),
  block_on_uncertainty: z.boolean(),
  reasons: z.array(z.strictObject({ code: ReasonSchema, count })),
  metadata_stripped: z.boolean(),
  metadata_removed: z.partialRecord(z.enum(['properties', 'comments', 'tracked_deletions', 'hidden_text', 'field_codes', 'custom_xml', 'attachments', 'exif', 'invisible_characters']), count),
  entity_counts_by_type: z.partialRecord(EntityTypeSchema, count),
  unique_entities_by_type: z.partialRecord(EntityTypeSchema, count),
  detector_versions: z.strictObject({
    engine: z.string(), identifiers: z.string(), financial: z.string(), contact: z.string(), matters: z.string(), names: z.string(), metadata: z.string(),
    ner: z.enum(['not_configured', 'ran', 'failed', 'not_reached']), ocr: z.enum(['not_configured', 'configured']),
  }),
  rules_loaded: z.boolean(),
});
export type Receipt = z.infer<typeof ReceiptSchema>;
