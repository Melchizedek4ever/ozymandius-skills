import { z } from "zod";
import { isObject, parsePointer, type JsonValue } from "./json.js";
import { currencyScale, parseDecimal } from "./money.js";

// ---------- Results ----------

export type Severity = "SOFT_WARN" | "HARD_FAIL";
export type RejectedStatus = "QUARANTINED" | "BLOCKED" | "HOLD_FOR_HUMAN_REVIEW";

export interface FieldViolation {
  /** JSON Pointer to the field. Empty for the whole payload or the request itself. */
  path: string;
  code: string;
  severity: Severity;
  message: string;
  received?: string;
  hint?: string;
}

export interface CoercionRecord {
  path: string;
  rule: CoercionRule["rule"];
  from_type: string;
  to_type: string;
  before: JsonValue;
  after: JsonValue;
}

export interface Receipt {
  receipt_id: string;
  contract_id: string;
  contract_version: string;
  workflow_id: string;
  step_id: string;
  payload_sha256: string;
  /** Hash of the forwarded payload, after coercion. */
  output_sha256: string;
  issued_at: string;
}

interface EnvelopeBase {
  envelope_version: "1";
  checked_at: string;
  workflow_id: string | null;
  step_id: string | null;
  contract_id: string | null;
  contract_version: string | null;
  severity: Severity | null;
  field_violations: FieldViolation[];
  coercions: CoercionRecord[];
  payload_sha256: string | null;
  /** canonical_json: sorted-key JSON of the parsed payload. raw_bytes: input that could not be parsed. */
  payload_sha256_basis: "canonical_json" | "raw_bytes" | null;
}

export interface PassEnvelope extends EnvelopeBase {
  status: "PASS";
  forward: true;
  payload: JsonValue;
  receipt: Receipt;
}

/** Deliberately has no `payload` property: there is nothing to forward by mistake. */
export interface RejectedEnvelope extends EnvelopeBase {
  status: RejectedStatus;
  forward: false;
  severity: Severity;
  sanitized_preview: JsonValue;
  routing: { queue: string; delivered: boolean | null };
  /** Set on REPLAY_DETECTED and IDEMPOTENCY_CONFLICT. */
  original_receipt?: Receipt;
}

export type GuardEnvelope = PassEnvelope | RejectedEnvelope;

// ---------- Contract document ----------

const pointer = z.string().refine((p) => {
  try { parsePointer(p); return true; } catch { return false; }
}, "must be a path such as /a/b or /items/*/c");
const id = z.string().regex(/^[A-Za-z0-9][\w.:-]{0,127}$/, "must be 1-128 letters, digits or . : _ -");
const decimal = z.string().refine((s) => (parseDecimal(s)?.units ?? -1n) >= 0n, 'must be a non-negative decimal string such as "0.01"');
const severity = z.enum(["SOFT_WARN", "HARD_FAIL"]);
const headerName = z.string().regex(/^[A-Za-z0-9-]+$/, "must be a header name");

export const coercionRuleSchema = z.object({
  path: pointer,
  rule: z.enum(["trim", "uppercase", "parse_number", "parse_boolean"]),
}).strict();
export type CoercionRule = z.infer<typeof coercionRuleSchema>;

const moneyRuleSchema = z.object({
  path: pointer,
  currency: z.string().refine((c) => currencyScale(c) !== undefined, "must be an ISO 4217 code").optional(),
  currency_path: pointer.optional(),
  allow_negative: z.boolean().default(false),
  optional: z.boolean().default(false),
}).strict().refine((r) => (r.currency === undefined) !== (r.currency_path === undefined), "set exactly one of currency, currency_path");

const sumRuleSchema = z.object({
  items: pointer,
  plus: z.array(pointer).default([]),
  minus: z.array(pointer).default([]),
  total: pointer,
  tolerance: decimal.default("0"),
  item_currency_path: pointer.optional(),
  currency_path: pointer.optional(),
  severity: severity.default("HARD_FAIL"),
}).strict().refine((r) => r.item_currency_path === undefined || r.currency_path !== undefined, "item_currency_path needs currency_path");

export const rulesSchema = z.object({
  identifiers: z.array(pointer).default([]),
  money: z.array(moneyRuleSchema).default([]),
  sums: z.array(sumRuleSchema).default([]),
  context_matches: z.array(z.object({ path: pointer, context_key: z.string().min(1) }).strict()).default([]),
}).strict();

const timestamp = z.string().refine(isIsoDateTime, "must be an ISO 8601 date-time with a UTC offset");

export const contractMetaSchema = z.object({
  contract_id: id,
  contract_version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH"),
  workflow_id: id,
  step_id: id,
  effective_from: timestamp.optional(),
  /** Required so that "never expires" is a decision (null), not an omission. */
  expires_at: timestamp.nullable(),
  required_headers: z.array(headerName).default([]),
  replay: z.union([
    z.object({ mode: z.literal("off") }).strict(),
    z.object({ mode: z.literal("payload_hash") }).strict(),
    z.object({ mode: z.literal("idempotency_header"), header: headerName }).strict(),
  ]),
  on_soft_warn: z.enum(["quarantine", "pass"]).default("quarantine"),
  dlq: z.string().min(1).optional(),
  coercions: z.array(coercionRuleSchema).default([]),
  redact: z.array(pointer).default([]),
  rules: rulesSchema.default({ identifiers: [], money: [], sums: [], context_matches: [] }),
}).strict();
export type ContractMeta = z.infer<typeof contractMetaSchema>;
export type ContractMetaInput = z.input<typeof contractMetaSchema>;

// ---------- ISO dates ----------

export function isIsoDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  // Date rolls 2026-02-30 over to March; a round trip exposes that.
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

export function isIsoDateTime(text: string): boolean {
  const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.exec(text);
  return m !== null && isIsoDate(m[1] as string);
}

// ---------- JSON Schema subset -> Zod ----------

export type JsonSchema = { [keyword: string]: unknown };

const FORMATS: Readonly<Record<string, (s: string) => boolean>> = {
  date: isIsoDate,
  "date-time": isIsoDateTime,
  uuid: (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s),
  email: (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s),
  uri: (s) => /^[a-z][a-z0-9+.-]*:\S+$/i.test(s) && URL.canParse(s),
  decimal: (s) => parseDecimal(s) !== null,
  currency: (s) => currencyScale(s) !== undefined,
};

const COMMON = ["type", "enum", "const", "title", "description", "$comment"];
const KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  object: ["properties", "required", "additionalProperties"],
  array: ["items", "minItems", "maxItems"],
  string: ["minLength", "maxLength", "pattern", "format"],
  number: ["minimum", "maximum"],
  integer: ["minimum", "maximum"],
  boolean: [],
  null: [],
};

/** Builds a Zod schema. An unsupported keyword throws: ignoring it would skip a check the author relies on. */
export function compileJsonSchema(node: unknown, at = "#"): z.ZodTypeAny {
  const fail = (message: string): never => { throw new Error(`JSON Schema ${at}: ${message}`); };
  if (!isObject(node)) return fail("must be an object");
  const types = Array.isArray(node["type"]) ? node["type"] : [node["type"]];
  const concrete = types.filter((t) => t !== "null");
  if (concrete.length > 1) fail("only one type, optionally with null, is supported");
  const type: unknown = concrete[0] ?? types[0];
  if (typeof type !== "string" || !Object.hasOwn(KEYWORDS, type)) return fail("missing or unsupported type");
  const allowed = [...COMMON, ...(KEYWORDS[type] ?? []), ...(at === "#" ? ["$schema", "$id"] : [])];
  for (const k of Object.keys(node)) if (!allowed.includes(k)) fail(`keyword "${k}" is not supported on type ${type}`);

  const num = (k: string, integer: boolean): number | undefined => {
    const v = node[k];
    if (v === undefined) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || (integer && (!Number.isInteger(v) || v < 0))) return fail(`${k} must be a valid number`);
    return v;
  };

  let schema: z.ZodTypeAny;
  switch (type) {
    case "object": {
      const properties = node["properties"] ?? {};
      if (!isObject(properties)) return fail("properties must be an object");
      const required = node["required"] ?? [];
      if (!Array.isArray(required)) return fail("required must be an array");
      for (const r of required) if (typeof r !== "string" || !Object.hasOwn(properties, r)) fail(`required names "${String(r)}", which is not in properties`);
      const shape: Record<string, z.ZodTypeAny> = {};
      for (const [k, child] of Object.entries(properties)) {
        const compiled = compileJsonSchema(child, `${at}/properties/${k}`);
        shape[k] = required.includes(k) ? compiled : compiled.optional();
      }
      const extra = node["additionalProperties"] ?? false;
      const base = z.object(shape);
      schema = extra === false ? base.strict() : extra === true ? base.passthrough() : base.catchall(compileJsonSchema(extra, `${at}/additionalProperties`));
      break;
    }
    case "array": {
      if (node["items"] === undefined) fail("items is required");
      let array = z.array(compileJsonSchema(node["items"], `${at}/items`));
      const min = num("minItems", true);
      const max = num("maxItems", true);
      if (min !== undefined) array = array.min(min);
      if (max !== undefined) array = array.max(max);
      schema = array;
      break;
    }
    case "string": {
      let s = z.string();
      const min = num("minLength", true);
      const max = num("maxLength", true);
      if (min !== undefined) s = s.min(min);
      if (max !== undefined) s = s.max(max);
      if (node["pattern"] !== undefined) {
        if (typeof node["pattern"] !== "string") return fail("pattern must be a string");
        s = s.regex(new RegExp(node["pattern"], "u"));
      }
      schema = s;
      const format = node["format"];
      if (format !== undefined) {
        const check = typeof format === "string" && Object.hasOwn(FORMATS, format) ? FORMATS[format] : undefined;
        if (!check) return fail(`format "${String(format)}" is not supported`);
        schema = s.superRefine((v, ctx) => {
          if (!check(v)) ctx.addIssue({ code: "custom", message: `Must be a valid ${String(format)}`, params: { guard_code: "FORMAT_INVALID" } });
        });
      }
      break;
    }
    case "number":
    case "integer": {
      let n = type === "integer" ? z.number().int() : z.number();
      const min = num("minimum", false);
      const max = num("maximum", false);
      if (min !== undefined) n = n.min(min);
      if (max !== undefined) n = n.max(max);
      schema = n;
      break;
    }
    case "boolean": schema = z.boolean(); break;
    default: schema = z.null();
  }

  const values = node["enum"] ?? (node["const"] === undefined ? undefined : [node["const"]]);
  if (node["enum"] !== undefined && node["const"] !== undefined) fail("use enum or const, not both");
  if (values !== undefined) {
    if (!Array.isArray(values) || values.length === 0 || values.some((v) => typeof v === "object" && v !== null)) return fail("enum needs at least one scalar value");
    schema = schema.superRefine((v: unknown, ctx) => {
      if (!values.includes(v)) ctx.addIssue({ code: "custom", message: `Must be one of: ${values.map(String).join(", ")}`, params: { guard_code: "ENUM_MISMATCH" } });
    });
  }
  return types.includes("null") && type !== "null" ? schema.nullable() : schema;
}

/** Whether a rule path points at something the schema declares. Catches typos that would disable a rule. */
export function schemaDeclares(node: unknown, segments: readonly string[]): boolean {
  const [head, ...rest] = segments;
  if (head === undefined) return true;
  if (!isObject(node)) return false;
  if (head === "*" || /^\d+$/.test(head)) {
    if (node["items"] !== undefined) return schemaDeclares(node["items"], rest);
  }
  const properties = node["properties"];
  return isObject(properties) && Object.hasOwn(properties, head) && schemaDeclares(properties[head], rest);
}
