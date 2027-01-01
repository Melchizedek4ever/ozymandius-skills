import { isObject, parsePointer, toPointer, type JsonObject, type JsonValue } from "./json.js";

const REDACTED = "[REDACTED]";
const MAX_STRING = 64;
const MAX_ITEMS = 5;
const MAX_KEYS = 50;
const MAX_LEVELS = 6;

/** Matched against the key with case and separators removed. */
const SENSITIVE_KEY =
  /pass(word|wd|phrase|code)|secret|token|apikey|accesskey|privatekey|credential|authorization|cookie|session|signature|ssn|socialsecurity|taxid|nationalid|passport|license|card|cvv|cvc|iban|accountnumber|routingnumber|swift|sortcode|email|phone|mobile|address|street|postal|zipcode|birth|dob|(first|last|full|middle|maiden|customer|contact|holder)name|^name$|^pin$|^auth$/;

const SENSITIVE_VALUES: readonly RegExp[] = [
  /[^\s@/]+@[^\s@/]+\.[^\s@/]+/g,
  /\b(?:bearer|basic)\s+\S+/gi,
  /\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g,
  /\b(?:\d[ -]?){12,18}\d\b/g,
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g,
  /\b(?=\w*\d)(?=\w*[A-Za-z])\w{32,}\b/g,
];

export function scrubText(text: string): string {
  return SENSITIVE_VALUES.reduce((t, re) => t.replace(re, REDACTED), text);
}

/** Scrubs every path segment, since map keys can hold data such as an email address. */
export function scrubPath(pointer: string): string {
  return pointer === "" ? "" : toPointer(parsePointer(pointer).map(scrubText));
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

function matchesPattern(path: readonly string[], pattern: readonly string[]): boolean {
  return path.length >= pattern.length && pattern.every((s, i) => s === "*" || s === path[i]);
}

/** True if the field, or anything that contains it, is sensitive. */
export function isSensitivePath(path: readonly string[], redact: readonly string[]): boolean {
  return path.some(isSensitiveKey) || redact.some((p) => matchesPattern(path, parsePointer(p)));
}

export function preview(root: JsonValue, redact: readonly string[], basePath: readonly string[] = []): JsonValue {
  const walk = (value: JsonValue, path: readonly string[], level: number): JsonValue => {
    if (value !== null && isSensitivePath(path, redact)) return REDACTED;
    if (typeof value === "string") {
      // Scrub first: truncating first could cut a secret so that no pattern matches it.
      const clean = scrubText(value);
      return clean.length > MAX_STRING ? `${clean.slice(0, MAX_STRING)}… (${value.length} chars)` : clean;
    }
    if (typeof value === "number") return scrubText(String(value)) === String(value) ? value : REDACTED;
    if (Array.isArray(value)) {
      if (level >= MAX_LEVELS) return `[array of ${value.length}]`;
      const out = value.slice(0, MAX_ITEMS).map((v, i) => walk(v, [...path, String(i)], level + 1));
      if (value.length > MAX_ITEMS) out.push(`… ${value.length - MAX_ITEMS} more items`);
      return out;
    }
    if (isObject(value)) {
      const keys = Object.keys(value);
      if (level >= MAX_LEVELS) return `[object with ${keys.length} keys]`;
      const out: JsonObject = {};
      for (const k of keys.slice(0, MAX_KEYS)) out[scrubText(k).slice(0, MAX_STRING)] = walk(value[k] as JsonValue, [...path, k], level + 1);
      if (keys.length > MAX_KEYS) out["…"] = `${keys.length - MAX_KEYS} more keys`;
      return out;
    }
    return value;
  };
  return walk(root, basePath, 0);
}

/** With no contract there are no redaction rules, so only top-level key names and types are shown. */
export function shapeOnly(value: JsonValue): JsonValue {
  if (!isObject(value)) return `[${typeName(value)}]`;
  const out: JsonObject = {};
  for (const k of Object.keys(value).slice(0, MAX_KEYS)) out[scrubText(k).slice(0, MAX_STRING)] = `[${typeName(value[k])}]`;
  return out;
}

export function typeName(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}
