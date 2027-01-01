import { createHash } from "node:crypto";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type JsonErrorCode =
  | "MALFORMED_JSON"
  | "DUPLICATE_KEY"
  | "FORBIDDEN_KEY"
  | "NUMBER_PRECISION_LOSS"
  | "NON_JSON_VALUE"
  | "MAX_DEPTH_EXCEEDED";

/** Messages never include payload content, so they are safe to log. */
export class JsonError extends Error {
  constructor(readonly code: JsonErrorCode, message: string, readonly path: string = "") {
    super(message);
    this.name = "JsonError";
  }
}

export const MAX_DEPTH = 64;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Decimal digits and exponent without leading/trailing zeros, so equal decimals compare equal. */
function decimalKey(lexeme: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(lexeme);
  if (!m) return "invalid";
  const fraction = m[3] ?? "";
  const digits = ((m[2] ?? "") + fraction).replace(/^0+/, "");
  if (digits === "") return "0";
  const trimmed = digits.replace(/0+$/, "");
  const exponent = Number(m[4] ?? 0) - fraction.length + (digits.length - trimmed.length);
  return `${m[1]}${trimmed}e${exponent}`;
}

/**
 * JSON.parse silently accepts duplicate keys and silently rounds numbers a double
 * cannot hold. Both corrupt data, so this parser rejects them.
 */
export function parseStrictJson(text: string): JsonValue {
  let i = 0;
  const fail = (message: string): never => {
    throw new JsonError("MALFORMED_JSON", `${message} at character ${i}`);
  };
  const ws = (): void => {
    while (i < text.length && " \t\n\r".includes(text.charAt(i))) i++;
  };
  const numberPattern = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

  const readString = (): string => {
    const start = i;
    if (text.charAt(i) !== '"') fail("Expected a string");
    i++;
    for (;;) {
      const c = text.charCodeAt(i);
      if (Number.isNaN(c)) fail("Unterminated string");
      if (c === 0x22) break;
      if (c < 0x20) fail("Unescaped control character");
      i += c === 0x5c ? 2 : 1;
    }
    i++;
    const lexeme = text.slice(start, i);
    try {
      return JSON.parse(lexeme) as string;
    } catch {
      return fail("Invalid string escape");
    }
  };

  const readValue = (path: string, depth: number): JsonValue => {
    if (depth > MAX_DEPTH) throw new JsonError("MAX_DEPTH_EXCEEDED", `Nesting exceeds ${MAX_DEPTH} levels`);
    ws();
    const c = text.charAt(i);
    if (c === "{") {
      i++;
      const out: JsonObject = {};
      ws();
      if (text.charAt(i) === "}") { i++; return out; }
      for (;;) {
        ws();
        const key = readString();
        const childPath = `${path}/${escapeSegment(key)}`;
        if (key === "__proto__") throw new JsonError("FORBIDDEN_KEY", "Key __proto__ is not allowed", childPath);
        if (Object.hasOwn(out, key)) throw new JsonError("DUPLICATE_KEY", "Object repeats a key", childPath);
        ws();
        if (text.charAt(i) !== ":") fail("Expected ':'");
        i++;
        out[key] = readValue(childPath, depth + 1);
        ws();
        const next = text.charAt(i);
        if (next === ",") { i++; continue; }
        if (next === "}") { i++; return out; }
        fail("Expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const out: JsonValue[] = [];
      ws();
      if (text.charAt(i) === "]") { i++; return out; }
      for (;;) {
        out.push(readValue(`${path}/${out.length}`, depth + 1));
        ws();
        const next = text.charAt(i);
        if (next === ",") { i++; continue; }
        if (next === "]") { i++; return out; }
        fail("Expected ',' or ']'");
      }
    }
    if (c === '"') return readString();
    for (const [word, value] of [["true", true], ["false", false], ["null", null]] as const) {
      if (text.startsWith(word, i)) { i += word.length; return value; }
    }
    numberPattern.lastIndex = i;
    const match = numberPattern.exec(text);
    if (!match) return fail("Unexpected token");
    i += match[0].length;
    const value = Number(match[0]);
    if (!Number.isFinite(value) || decimalKey(match[0]) !== decimalKey(String(value))) {
      throw new JsonError("NUMBER_PRECISION_LOSS", "Number cannot be represented exactly; send it as a string", path);
    }
    return value === 0 ? 0 : value;
  };

  const value = readValue("", 0);
  ws();
  if (i !== text.length) fail("Unexpected trailing content");
  return value;
}

/** Deep-copies an in-memory value, rejecting anything JSON.stringify would drop or rewrite. */
export function cloneStrictJson(value: unknown, path = "", depth = 0): JsonValue {
  const bad = (what: string): never => {
    throw new JsonError("NON_JSON_VALUE", `${what} is not a JSON value`, path);
  };
  if (depth > MAX_DEPTH) throw new JsonError("MAX_DEPTH_EXCEEDED", `Nesting exceeds ${MAX_DEPTH} levels`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) bad(Number.isNaN(value) ? "NaN" : "Infinity");
    return value === 0 ? 0 : value;
  }
  if (Array.isArray(value)) {
    const out: JsonValue[] = [];
    for (let i = 0; i < value.length; i++) out.push(cloneStrictJson(value[i], `${path}/${i}`, depth + 1));
    return out;
  }
  if (typeof value !== "object") return bad(typeof value);
  const proto: unknown = Object.getPrototypeOf(value);
  // Objects from another realm (such as a vm sandbox) have their own Object.prototype.
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return bad("Class instance");
  if (Object.getOwnPropertySymbols(value).length > 0) return bad("Symbol-keyed property");
  const out: JsonObject = {};
  for (const key of Object.keys(value)) {
    const childPath = `${path}/${escapeSegment(key)}`;
    if (key === "__proto__") throw new JsonError("FORBIDDEN_KEY", "Key __proto__ is not allowed", childPath);
    out[key] = cloneStrictJson((value as Record<string, unknown>)[key], childPath, depth + 1);
  }
  return out;
}

export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k] as JsonValue)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function escapeSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function toPointer(segments: readonly (string | number)[]): string {
  return segments.map((s) => `/${escapeSegment(String(s))}`).join("");
}

/** Parses a JSON Pointer. A `*` segment matches every element of an array. */
export function parsePointer(pointer: string): string[] {
  if (!/^(\/([^~/]|~[01])+)+$/.test(pointer)) throw new Error(`Invalid path "${pointer}"; use /a/b or /items/*/c`);
  return pointer.slice(1).split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export interface Match {
  path: string[];
  value: JsonValue;
  /** Array indexes the wildcards matched, outermost first. */
  indexes: string[];
}

export function resolvePath(root: JsonValue, pointer: string): { matches: Match[]; missing: string[] } {
  const segments = parsePointer(pointer);
  const matches: Match[] = [];
  const missing: string[] = [];
  const walk = (value: JsonValue, depth: number, path: string[], indexes: string[]): void => {
    const segment = segments[depth];
    if (segment === undefined) { matches.push({ path, value, indexes }); return; }
    if (segment === "*") {
      if (!Array.isArray(value)) { missing.push(toPointer([...path, "*"])); return; }
      value.forEach((v, i) => walk(v, depth + 1, [...path, String(i)], [...indexes, String(i)]));
      return;
    }
    if (typeof value === "object" && value !== null && Object.hasOwn(value, segment)) {
      walk((value as JsonObject)[segment] as JsonValue, depth + 1, [...path, segment], indexes);
    } else {
      missing.push(toPointer([...path, segment]));
    }
  };
  walk(root, 0, [], []);
  return { matches, missing };
}

/** Replaces each `*` with the indexes another path matched, in order. */
export function bindWildcards(pointer: string, indexes: readonly string[]): string {
  let n = 0;
  return toPointer(parsePointer(pointer).map((s) => (s === "*" ? indexes[n++] ?? "*" : s)));
}

export function setAt(root: JsonValue, path: readonly string[], value: JsonValue): void {
  let node = root;
  for (const segment of path.slice(0, -1)) node = (node as JsonObject)[segment] as JsonValue;
  (node as JsonObject)[path[path.length - 1] as string] = value;
}
