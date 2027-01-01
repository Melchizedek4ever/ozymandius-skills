import { resolvePath, setAt, type JsonValue } from "./json.js";
import { parseDecimal } from "./money.js";
import { preview, scrubPath, typeName } from "./redact.js";
import type { CoercionRecord, CoercionRule, FieldViolation } from "./schemas.js";

type Outcome = { value: JsonValue } | { refused: string };

function coerce(rule: CoercionRule["rule"], value: JsonValue): Outcome {
  // Only strings are ever converted. null, objects and wrong types go to the schema untouched.
  if (typeof value !== "string") return { value };
  switch (rule) {
    case "trim":
      return { value: value.trim() };
    case "uppercase":
      return { value: value.toUpperCase() };
    case "parse_number": {
      // The strict grammar refuses "", "NaN", "Infinity", "1,000", "$5", "1e3" and "007".
      const decimal = parseDecimal(value);
      if (!decimal) return { refused: "String is not a plain decimal number" };
      const n = Number(value);
      const back = Number.isFinite(n) ? parseDecimal(String(n)) : null;
      const scale = Math.max(decimal.scale, back?.scale ?? 0);
      const exact = back !== null
        && back.units * 10n ** BigInt(scale - back.scale) === decimal.units * 10n ** BigInt(scale - decimal.scale);
      return exact ? { value: n === 0 ? 0 : n } : { refused: "Number would lose precision" };
    }
    case "parse_boolean":
      if (value === "true") return { value: true };
      if (value === "false") return { value: false };
      return { refused: 'String is not exactly "true" or "false"' };
  }
}

/** Applies the contract's opt-in rules in order to `payload` (the guard's private copy). */
export function applyCoercions(
  payload: JsonValue,
  rules: readonly CoercionRule[],
  redact: readonly string[],
): { records: CoercionRecord[]; violations: FieldViolation[] } {
  const records: CoercionRecord[] = [];
  const violations: FieldViolation[] = [];
  for (const { path: pointer, rule } of rules) {
    for (const match of resolvePath(payload, pointer).matches) {
      const path = scrubPath(`/${match.path.map((s) => s.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`);
      const outcome = coerce(rule, match.value);
      if ("refused" in outcome) {
        violations.push({
          path, code: "COERCION_REFUSED", severity: "HARD_FAIL",
          message: `${rule}: ${outcome.refused}`, received: typeName(match.value),
        });
      } else if (outcome.value !== match.value) {
        setAt(payload, match.path, outcome.value);
        records.push({
          path, rule,
          from_type: typeName(match.value), to_type: typeName(outcome.value),
          before: preview(match.value, redact, match.path), after: preview(outcome.value, redact, match.path),
        });
      }
    }
  }
  return { records, violations };
}
