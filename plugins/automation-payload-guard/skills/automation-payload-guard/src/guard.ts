import { applyCoercions } from "./coercion.js";
import type { Contract, ContractRegistry } from "./contracts.js";
import {
  bindWildcards, canonicalJson, cloneStrictJson, isObject, JsonError, parsePointer, parseStrictJson, resolvePath, sha256, toPointer,
  type JsonObject, type JsonValue, type Match,
} from "./json.js";
import { add, currencyScale, isUnsafeMoneyNumber, negate, parseDecimal, toDecimal, withinTolerance, type Decimal } from "./money.js";
import { createReceipt, type DeadLetterSink, type ReceiptStore } from "./receipts.js";
import { preview, scrubPath, scrubText, shapeOnly, typeName } from "./redact.js";
import type {
  CoercionRecord, FieldViolation, GuardEnvelope, Receipt, RejectedEnvelope, RejectedStatus, Severity,
} from "./schemas.js";

export interface GuardRequest {
  workflow_id: string;
  step_id: string;
  /** Optional cross-checks. If given, they must equal the pinned contract. */
  contract_id?: string;
  contract_version?: string;
  headers?: Record<string, string | string[] | undefined>;
  /** Trusted session values, such as tenant_id. Never fill this from the payload. */
  context?: Record<string, string>;
  /** A string or bytes are read as raw JSON text. Prefer them: parsed objects may already have lost data. */
  payload: unknown;
}

export interface GuardOptions {
  registry: ContractRegistry;
  receipts?: ReceiptStore;
  deadLetters?: DeadLetterSink;
  now?: () => Date;
  max_bytes?: number;
}

/** Thrown by unwrapOrThrow so that the workflow step turns red. */
export class GuardRejectedError extends Error {
  override name = "GuardRejectedError";
  constructor(readonly envelope: RejectedEnvelope) {
    super(`${envelope.status}: ${envelope.field_violations.map((v) => `${v.code} ${v.path}`.trim()).join(", ")}`);
  }
}

export function unwrapOrThrow(envelope: GuardEnvelope): JsonValue {
  if (envelope.status !== "PASS") throw new GuardRejectedError(envelope);
  return envelope.payload;
}

const DEFAULT_MAX_BYTES = 1_048_576;
const hard = (path: string, code: string, message: string, extra: Partial<FieldViolation> = {}): FieldViolation =>
  ({ path, code, severity: "HARD_FAIL", message, ...extra });

/** Stops the check at once, before the payload itself is judged. */
class Stop extends Error {
  constructor(readonly status: RejectedStatus, readonly violation: FieldViolation, readonly original?: Receipt) {
    super(violation.code);
  }
}
const block = (code: string, message: string, path = ""): Stop => new Stop("BLOCKED", hard(path, code, message));
const hold = (code: string, message: string): Stop => new Stop("HOLD_FOR_HUMAN_REVIEW", hard("", code, message));

interface State {
  contract: Contract | null;
  payload: JsonValue | undefined;
  sha: string | null;
  basis: "canonical_json" | "raw_bytes" | null;
  violations: FieldViolation[];
  coercions: CoercionRecord[];
}

export function createGuard(options: GuardOptions): (request: GuardRequest) => Promise<GuardEnvelope> {
  return async (request) => {
    const state: State = { contract: null, payload: undefined, sha: null, basis: null, violations: [], coercions: [] };
    let checkedAt = new Date().toISOString();
    try {
      const now = (options.now ?? (() => new Date()))();
      if (!Number.isNaN(now.getTime())) checkedAt = now.toISOString();
      const receipt = await check(request, options, state, now);
      return {
        ...base(request, state, checkedAt), status: "PASS", forward: true,
        severity: state.violations.length > 0 ? "SOFT_WARN" : null,
        payload: state.payload as JsonValue, receipt,
      };
    } catch (error) {
      const stop = error instanceof Stop
        ? error
        // The message could quote payload data, so only the error type is reported.
        : hold("INTERNAL_ERROR", `The check itself failed (${error instanceof Error ? scrubText(error.name) : "unknown error"})`);
      if (!state.violations.includes(stop.violation)) state.violations.unshift(stop.violation);
      return await reject(request, options, state, checkedAt, stop);
    }
  };
}

async function check(request: GuardRequest, options: GuardOptions, state: State, now: Date): Promise<Receipt> {
  if (!isObject(request)) throw block("REQUEST_INVALID", "Request must be an object");

  // 1. Hash first, so that even a request without a contract can be traced.
  const payloadError = readPayload(request.payload, options.max_bytes ?? DEFAULT_MAX_BYTES, state);

  if (Number.isNaN(now.getTime())) throw new Error("Clock returned an invalid date");

  // 2. Contract
  for (const field of ["workflow_id", "step_id"] as const) {
    if (typeof request[field] !== "string" || request[field] === "") throw block("REQUEST_INVALID", `${field} is required`);
  }
  const contract = options.registry.pinned(request.workflow_id, request.step_id);
  if (request.contract_id !== undefined && !options.registry.has(request.contract_id)) {
    throw block("UNKNOWN_CONTRACT", "contract_id is not registered");
  }
  if (!contract) throw block("UNKNOWN_CONTRACT", "No contract is pinned for this workflow step");
  state.contract = contract;
  if ((request.contract_id !== undefined && request.contract_id !== contract.contract_id)
    || (request.contract_version !== undefined && request.contract_version !== contract.contract_version)) {
    throw block("CONTRACT_PIN_MISMATCH", "Requested contract is not the one pinned for this step");
  }
  if (contract.expires_at !== null && now.getTime() >= Date.parse(contract.expires_at)) {
    throw hold("CONTRACT_EXPIRED", `Contract expired at ${contract.expires_at}`);
  }
  if (contract.effective_from !== undefined && now.getTime() < Date.parse(contract.effective_from)) {
    throw hold("CONTRACT_NOT_YET_EFFECTIVE", `Contract starts at ${contract.effective_from}`);
  }

  // 3. Headers, payload text, session
  const headers = readHeaders(request.headers ?? {});
  const wanted = [...contract.required_headers, ...(contract.replay.mode === "idempotency_header" ? [contract.replay.header] : [])];
  for (const name of new Set(wanted.map((h) => h.toLowerCase()))) {
    if (!headers.get(name)) throw block("MISSING_HEADER", `Required header ${name} is missing, empty or repeated`);
  }
  if (payloadError) throw payloadError;
  const payload = state.payload as JsonValue;
  const context = request.context ?? {};
  for (const { context_key } of contract.rules.context_matches) {
    const expected = Object.hasOwn(context, context_key) ? context[context_key] : undefined;
    if (typeof expected !== "string" || expected.trim() === "") throw block("MISSING_CONTEXT", `Session context has no ${context_key}`);
  }

  // 4. Coerce (opt-in), then validate
  const coerced = applyCoercions(payload, contract.coercions, contract.redact);
  state.coercions = coerced.records;
  state.violations = coerced.violations;
  const issue = (v: FieldViolation): void => {
    if (!state.violations.some((e) => e.severity === "HARD_FAIL" && (v.path === e.path || v.path.startsWith(`${e.path}/`)))) state.violations.push(v);
  };
  checkSchema(contract, payload, issue);
  renameHints(contract, payload, state.violations);
  checkRules(contract, payload, issue, state.violations);

  // A wrong tenant is never treated as a data-quality problem.
  for (const { path, context_key } of contract.rules.context_matches) {
    for (const m of resolvePath(payload, path).matches) {
      if (m.value !== context[context_key]) throw block("CONTEXT_MISMATCH", `Does not match ${context_key} of this session`, where(m.path));
    }
  }

  const worst = worstOf(state.violations);
  if (worst === "HARD_FAIL" || (worst === "SOFT_WARN" && contract.on_soft_warn === "quarantine")) {
    throw new Stop("QUARANTINED", state.violations[0] as FieldViolation);
  }

  // 5. Claim last, so that a rejected payload can be fixed and sent again.
  const receipt = createReceipt({
    contract_id: contract.contract_id, contract_version: contract.contract_version,
    workflow_id: contract.workflow_id, step_id: contract.step_id,
    payload_sha256: state.sha as string, output_sha256: sha256(canonicalJson(payload)), issued_at: now.toISOString(),
  });
  await claim(contract, headers, context, options.receipts, receipt);
  return receipt;
}

function readPayload(input: unknown, maxBytes: number, state: State): Stop | null {
  const raw = typeof input === "string" ? Buffer.from(input, "utf8") : input instanceof Uint8Array ? input : null;
  try {
    if (raw) {
      state.sha = sha256(raw);
      state.basis = "raw_bytes";
      if (raw.byteLength > maxBytes) return block("PAYLOAD_TOO_LARGE", `Payload exceeds ${maxBytes} bytes`);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
      } catch {
        return block("MALFORMED_JSON", "Payload is not valid UTF-8");
      }
      state.payload = parseStrictJson(text);
    } else {
      state.payload = cloneStrictJson(input);
    }
    const canonical = canonicalJson(state.payload);
    if (Buffer.byteLength(canonical) > maxBytes) {
      state.payload = undefined;
      return block("PAYLOAD_TOO_LARGE", `Payload exceeds ${maxBytes} bytes`);
    }
    state.sha = sha256(canonical);
    state.basis = "canonical_json";
    return null;
  } catch (error) {
    if (error instanceof JsonError) return block(error.code, error.message, scrubPath(error.path));
    throw error;
  }
}

function readHeaders(input: NonNullable<GuardRequest["headers"]>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of Object.entries(input)) {
    const key = name.toLowerCase();
    // Two values for one header are ambiguous, so they count as none.
    out.set(key, typeof value === "string" && !out.has(key) ? value.trim() : "");
  }
  return out;
}

async function claim(
  contract: Contract, headers: Map<string, string>, context: Record<string, string>, store: ReceiptStore | undefined, receipt: Receipt,
): Promise<void> {
  const { replay } = contract;
  if (replay.mode === "off") return;
  if (!store) throw hold("RECEIPT_STORE_MISSING", "The contract checks for replays, but the guard has no receipt store");
  const identity = replay.mode === "payload_hash" ? receipt.payload_sha256 : headers.get(replay.header.toLowerCase()) as string;
  // The version is left out: an upgrade must not let an old message through again.
  const scope = contract.rules.context_matches.map((r) => context[r.context_key] as string);
  const key = JSON.stringify([contract.contract_id, contract.workflow_id, contract.step_id, replay.mode, ...scope, identity]);
  let existing: Receipt | null;
  try {
    existing = await store.claim(key, receipt);
  } catch {
    throw hold("RECEIPT_STORE_ERROR", "The receipt store failed, so a replay cannot be ruled out");
  }
  if (existing === null) return;
  if (!isObject(existing) || typeof existing.payload_sha256 !== "string") throw hold("RECEIPT_STORE_ERROR", "The receipt store returned an invalid receipt");
  if (existing.payload_sha256 === receipt.payload_sha256) {
    throw new Stop("BLOCKED", hard("", "REPLAY_DETECTED", "This payload has already passed"), existing);
  }
  throw new Stop("HOLD_FOR_HUMAN_REVIEW", hard("", "IDEMPOTENCY_CONFLICT", "This idempotency key was used for a different payload"), existing);
}

// ---------- Schema ----------

interface Issue {
  code?: string;
  path: PropertyKey[];
  message: string;
  keys?: string[];
  params?: { guard_code?: unknown };
}

function checkSchema(contract: Contract, payload: JsonValue, report: (v: FieldViolation) => void): void {
  // The validator gets its own copy: a transform that edits in place must not reach the output.
  const result = contract.validator.safeParse(cloneStrictJson(payload));
  if (!result.success) {
    for (const raw of result.error.issues as unknown as Issue[]) {
      const segments = raw.path.map(String);
      if (raw.code === "unrecognized_keys") {
        for (const k of raw.keys ?? []) report(hard(where([...segments, k]), "UNKNOWN_FIELD", "Field is not in the contract"));
        continue;
      }
      const value = at(payload, segments);
      const received = typeName(value);
      let code = "CONSTRAINT_VIOLATION";
      if (value === undefined) code = "MISSING_FIELD";
      else if (value === null) code = "NULL_VALUE";
      else if (raw.code === "invalid_type") code = "TYPE_MISMATCH";
      else if (raw.code === "invalid_enum_value" || raw.code === "invalid_value" || raw.code === "invalid_literal") code = "ENUM_MISMATCH";
      else if (raw.code === "invalid_union") code = "TYPE_MISMATCH";
      else if (raw.code === "custom" && typeof raw.params?.guard_code === "string") code = raw.params.guard_code;
      // Zod 3 quotes the received value in its enum message, so that message is never copied.
      const message = code === "ENUM_MISMATCH" && raw.code !== "custom" ? "Value is not one of the allowed values" : code === "MISSING_FIELD" ? "Required field is missing" : code === "NULL_VALUE" ? "Field must not be null" : scrubText(raw.message);
      report(hard(where(segments), code, message, { received }));
    }
    // A schema that fails without saying why must still fail.
    if (result.error.issues.length === 0) report(hard("", "SCHEMA_VIOLATION", "Schema refused the payload"));
    return;
  }
  // Zod can strip, default or transform while reporting success. Any such change is a failure here.
  let output: JsonValue;
  try {
    output = cloneStrictJson(result.data);
  } catch {
    report(hard("", "SCHEMA_CHANGED_PAYLOAD", "Schema turned the payload into something that is not JSON"));
    return;
  }
  const walk = (a: JsonValue | undefined, b: JsonValue | undefined, path: string[]): void => {
    if (a !== undefined && b === undefined) { report(hard(where(path), "UNKNOWN_FIELD", "Field is not in the contract")); return; }
    if (isObject(a) && isObject(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(own(a, k), own(b, k), [...path, k]);
    } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      a.forEach((v, i) => walk(v, b[i], [...path, String(i)]));
    } else if (b !== undefined && (a === undefined || canonicalJson(a) !== canonicalJson(b))) {
      report(hard(where(path), "SCHEMA_CHANGED_PAYLOAD", "Schema default or transform would change this field; use a coercion rule"));
    }
  };
  walk(payload, output, []);
}

// ---------- Renamed keys ----------

/** total_amount, totalAmount, "Total Amount" and amount_total all give the same words. */
function words(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join("");
}

function looksRenamed(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x === y && x !== "") return true;
  if (Math.min(a.length, b.length) < 5) return false;
  return editDistance(a.toLowerCase(), b.toLowerCase(), 2) <= 2;
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min((row[j] as number) + 1, (next[j - 1] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] as number;
}

function renameHints(contract: Contract, payload: JsonValue, violations: FieldViolation[]): void {
  const pair = (parent: string[], missing: string, found: string): void => {
    const missingPath = where([...parent, missing]);
    const foundPath = where([...parent, found]);
    const known = violations.filter((v) => (v.path === missingPath && v.code === "MISSING_FIELD") || (v.path === foundPath && v.code === "UNKNOWN_FIELD"));
    for (const v of known) v.hint = v.path === missingPath ? `Possibly renamed to ${foundPath}` : `Possibly a rename of ${missingPath}`;
    if (known.length === 0) {
      violations.push({ path: foundPath, code: "POSSIBLE_RENAME", severity: "SOFT_WARN", message: `Looks like a rename of ${missingPath}, which is absent` });
    }
  };
  if (contract.json_schema) {
    const walk = (node: unknown, value: JsonValue, path: string[]): void => {
      if (!isObject(node)) return;
      if (Array.isArray(value)) { value.forEach((v, i) => walk(node["items"], v, [...path, String(i)])); return; }
      const properties = node["properties"];
      if (!isObject(value) || !isObject(properties)) return;
      const absent = Object.keys(properties).filter((k) => !Object.hasOwn(value, k));
      for (const k of Object.keys(value)) {
        if (Object.hasOwn(properties, k)) { walk(properties[k], value[k] as JsonValue, [...path, k]); continue; }
        const match = absent.find((m) => looksRenamed(m, k));
        if (match !== undefined) pair(path, match, k);
      }
    };
    walk(contract.json_schema, payload, []);
    return;
  }
  // Native Zod schemas cannot be walked, so pair up what validation reported.
  const split = (v: FieldViolation): string[] => (v.path === "" ? [] : parsePointer(v.path));
  const unknown = violations.filter((v) => v.code === "UNKNOWN_FIELD").map(split);
  for (const m of violations.filter((v) => v.code === "MISSING_FIELD").map(split)) {
    const parent = m.slice(0, -1);
    const found = unknown.find((u) => toPointer(u.slice(0, -1)) === toPointer(parent) && looksRenamed(m[m.length - 1] ?? "", u[u.length - 1] ?? ""));
    if (found) pair(parent, m[m.length - 1] as string, found[found.length - 1] as string);
  }
}

// ---------- Semantic rules ----------

/** What a broken integration writes when it turns an absent value into text. */
const PLACEHOLDER = /^(null|undefined|nan|none|n\/a|\[object object\]|\{\{.*\}\})$/i;

function checkRules(contract: Contract, payload: JsonValue, report: (v: FieldViolation) => void, violations: readonly FieldViolation[]): void {
  const { rules } = contract;
  const find = (pointer: string, optional = false): Match[] => {
    const { matches, missing } = resolvePath(payload, pointer);
    if (!optional) for (const path of missing) report(hard(scrubPath(path), "MISSING_FIELD", "Field needed by a contract rule is missing", { received: "missing" }));
    return matches;
  };
  const currencyAt = (pointer: string): { value: unknown; path: string } => {
    const m = resolvePath(payload, pointer).matches[0];
    return { value: m?.value, path: scrubPath(pointer) };
  };

  for (const pointer of rules.identifiers) {
    for (const { path, value } of find(pointer)) {
      const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
      if (typeof text !== "string") report(hard(where(path), "IDENTIFIER_INVALID", "Identifier must be text or a whole number", { received: typeName(value) }));
      else if (text.trim() === "") report(hard(where(path), "IDENTIFIER_EMPTY", "Identifier is empty"));
      else if (PLACEHOLDER.test(text.trim())) report(hard(where(path), "IDENTIFIER_PLACEHOLDER", "Identifier is a placeholder for a missing value"));
    }
  }

  for (const rule of rules.money) {
    for (const { path, value, indexes } of find(rule.path, rule.optional)) {
      if (value === null && rule.optional) continue;
      const here = where(path);
      let currency: unknown = rule.currency;
      if (rule.currency_path !== undefined) {
        const c = currencyAt(bindWildcards(rule.currency_path, indexes));
        currency = c.value;
        if (currencyScale(currency) === undefined) {
          report(hard(c.path, "CURRENCY_INVALID", "Must be an ISO 4217 code in capitals", { received: typeName(currency) }));
          continue;
        }
      }
      const amount = toDecimal(value);
      if (!amount) { report(hard(here, "MONEY_INVALID", "Must be a plain decimal amount", { received: typeName(value) })); continue; }
      const scale = currencyScale(currency) as number;
      if (typeof value === "number" && isUnsafeMoneyNumber(value)) {
        report(hard(here, "MONEY_PRECISION", "Number has more digits than a float holds safely; send a string"));
      } else if (amount.scale > scale) {
        report(hard(here, "MONEY_PRECISION", `More than ${scale} decimal places for ${String(currency)}`));
      } else if (amount.units < 0n && !rule.allow_negative) {
        report(hard(here, "MONEY_NEGATIVE", "Negative amounts are not allowed by this contract"));
      }
    }
  }

  for (const rule of rules.sums) {
    const operands = [rule.items, ...rule.plus, ...rule.minus, rule.total].map((p) => find(p));
    if (rule.item_currency_path !== undefined && rule.currency_path !== undefined) {
      const total = currencyAt(rule.currency_path).value;
      for (const { path, value } of find(rule.item_currency_path)) {
        if (value !== total) report(hard(where(path), "CURRENCY_MISMATCH", "Item currency differs from the total's currency"));
      }
    }
    // With any operand already in doubt, the sum says nothing, and the payload fails anyway.
    if (violations.some((v) => v.severity === "HARD_FAIL")) continue;
    const sum = (matches: readonly Match[]): Decimal | null => matches.reduce<Decimal | null>((total, m) => {
      const d = toDecimal(m.value);
      return total && d ? add(total, d) : null;
    }, { units: 0n, scale: 0 });
    const parts = operands.map(sum);
    const total = operands[operands.length - 1]?.length === 1 ? parts[parts.length - 1] : null;
    const added = parts.slice(0, -1).reduce<Decimal | null>((acc, d, i) => (acc && d ? add(acc, i > rule.plus.length ? negate(d) : d) : null), { units: 0n, scale: 0 });
    const path = scrubPath(rule.total);
    if (!total || !added) report(hard(path, "SUM_UNVERIFIABLE", "An amount in this sum is not a plain decimal"));
    else if (!withinTolerance(added, total, parseDecimal(rule.tolerance) as Decimal)) {
      report({ path, code: "SUM_MISMATCH", severity: rule.severity, message: `Parts do not add up to the total (tolerance ${rule.tolerance})` });
    }
  }

  for (const { path } of rules.context_matches) find(path);
}

// ---------- Envelope ----------

function base(request: GuardRequest, state: State, checkedAt: string) {
  const text = (v: unknown): string | null => (typeof v === "string" ? scrubText(v).slice(0, 128) : null);
  const r: Partial<GuardRequest> = isObject(request) ? request : {};
  return {
    envelope_version: "1" as const, checked_at: checkedAt,
    workflow_id: text(r.workflow_id), step_id: text(r.step_id),
    contract_id: state.contract?.contract_id ?? text(r.contract_id), contract_version: state.contract?.contract_version ?? null,
    field_violations: state.violations, coercions: state.coercions,
    payload_sha256: state.sha, payload_sha256_basis: state.basis,
  };
}

async function reject(request: GuardRequest, options: GuardOptions, state: State, checkedAt: string, stop: Stop): Promise<RejectedEnvelope> {
  let sanitized: JsonValue = "[unreadable payload]";
  if (state.payload !== undefined) sanitized = state.contract ? preview(state.payload, state.contract.redact) : shapeOnly(state.payload);
  const queue = stop.status === "HOLD_FOR_HUMAN_REVIEW" ? "human-review" : state.contract?.dlq ?? "dead-letter";
  const envelope: RejectedEnvelope = {
    ...base(request, state, checkedAt), status: stop.status, forward: false,
    severity: worstOf(state.violations) ?? "HARD_FAIL", sanitized_preview: sanitized,
    routing: { queue, delivered: options.deadLetters ? true : null },
    ...(stop.original ? { original_receipt: stop.original } : {}),
  };
  try {
    await options.deadLetters?.send(envelope);
  } catch {
    envelope.routing.delivered = false;
  }
  return envelope;
}

function worstOf(violations: readonly FieldViolation[]): Severity | null {
  if (violations.some((v) => v.severity === "HARD_FAIL")) return "HARD_FAIL";
  return violations.length > 0 ? "SOFT_WARN" : null;
}

function where(path: readonly string[]): string {
  return scrubPath(toPointer(path));
}

function own(value: Record<string, JsonValue>, key: string): JsonValue | undefined {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

function at(root: JsonValue, path: readonly string[]): JsonValue | undefined {
  let node: JsonValue | undefined = root;
  for (const s of path) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, s)) return undefined;
    node = (node as JsonObject)[s];
  }
  return node;
}
