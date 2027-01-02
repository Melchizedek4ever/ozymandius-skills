// The boundary. A payload comes out only if every check passed. In every other case sanitized_payload is null.
import { randomBytes } from "node:crypto";
import { clauseIndex, detect, encoded, type Entry, entriesOf, entryOf, keepRes, keepSet, learn, markers, mixed, normalize, type Rules, type Span, termsLeft } from "./detectors.js";
import { checkOverride } from "./override.js";
import { canonical, type Channel, ENGINE, type EntityClass, type NerHook, nerSchema, OVERRIDABLE, type OverrideRequest, type Policy, policySchema, type Reason, type Receipt, type RiskLevel, sha256 } from "./schemas.js";
import { MatterVault, TOKEN, VaultError } from "./vault.js";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface Attachment { name: string; bytes: Uint8Array }
/** Fits PrivilegeGate of privilege-redaction-gate. */
export interface PrivilegeGateLike { process(bytes: Uint8Array): Promise<{ status: string; text: string | null }> }
/** Wrap the guard of automation-payload-guard: (payload) => guard({ workflow_id, step_id, headers, context, payload }) */
export type PayloadGuardLike = (payload: Json) => Promise<{ status: string; payload?: unknown }>;
export interface RedactorOptions { policy: unknown; run_id?: string; gate?: PrivilegeGateLike; guard?: PayloadGuardLike; ner?: NerHook; now?: () => number }
export interface Outbound { payload: Json; channel?: Channel; /** tokenize can be undone here, strip cannot. Outreach is always stripped. */ mode?: "tokenize" | "strip"; attachments?: Attachment[]; override?: unknown }
export interface Result {
  risk_level: RiskLevel; sanitized_payload: Json; sanitized_attachments: { name: string; text: string }[]; /** Places in `attachments` that a signed override lets out as they are. */ released_attachments: number[];
  redaction_map_ref: string | null; entity_counts: Receipt["entity_counts"]; reasons: Receipt["reasons"]; receipt: Receipt; /** For a person to sign, if all that blocks can be overridden. */ override_request: OverrideRequest | null;
}

const MAX = 200_000, FILL = "\uE000", RUN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/, TEXT_FILE = /\.(?:txt|md|csv)$/i;
class Stop extends Error { constructor(readonly code: Reason, readonly count = 1) { super(code); } }
/** What a field name says about its value. */
const KEYS: [EntityClass, RegExp][] = [
  ["COUNSEL_INFO", /^(?:(?:opposing|lead|local|outside)?(?:counsel|attorney|lawyer|solicitor|lawfirm)(?:name)?|barn(?:o|umber))$/], ["CLIENT_NAME", /^(?:client|clientname|insured|insuredname)$/], ["COUNTERPARTY", /^(?:counterparty|opposingparty|adverseparty|plaintiff|defendant|respondent|petitioner|claimant|buyer|seller|party)(?:name)?$/],
  ["MATTER_ID", /^(?:matter|file|engagement|project|deal)(?:id|no|number|ref|code|name)?$/], ["COURT_DOCKET", /^(?:docket|case|cause|index)(?:id|no|number|ref)$|^docket$/], ["TAX_OR_GOV_ID", /^(?:ssn|ein|tin|itin|taxid|vat(?:id|no|number)?|passport(?:no|number)?|iban|account(?:no|number)|nationalid)$/],
  ["FINANCIAL_AMOUNT", /(?:fee|fees|amount|rate|retainer|price|total|settlement|offer|demand|damages|budget|cost|value|balance|salary|cap)(?:usd|eur|gbp)?$/], ["CONFIDENTIAL_CLAUSE", /^(?:clause|clausetext|excerpt|provision)$/], ["CONTACT_INFO", /^(?:email|phone|mobile|fax|address|street|url|website)(?:address|number)?$/], ["UNLISTED_NAME", /^(?:name|firstname|lastname|surname|fullname|person|contact|author|recipient|sender|signatory|witness|judge)$/],
];
const classOfKey = (k: string): EntityClass | null => { const n = k.toLowerCase().replace(/[^a-z]/g, ""); return KEYS.find(([, re]) => re.test(n))?.[0] ?? null; };

export class MatterRedactor {
  readonly run_id: string; #policy: Policy | null = null; #policyHash: string | null = null; #bad: Reason | null = null; #vault: MatterVault; #o: RedactorOptions; #base: Entry[] = []; #clauses: Rules["clauses"] = []; #keep = new Set<string>(); #harmless: RegExp[] = []; #learned = new Map<string, Entry>(); #queue: Promise<unknown> = Promise.resolve(); #now: () => number;
  constructor(o: RedactorOptions) {
    this.#o = o; this.#now = o.now ?? Date.now; this.run_id = o.run_id ?? `run-${randomBytes(6).toString("hex")}`; if (!RUN.test(this.run_id)) throw new Error("run_id may hold letters, digits, - and _.");
    if (o.policy === undefined || o.policy === null) this.#bad = "POLICY_MISSING"; else { const p = policySchema.safeParse(o.policy); if (p.success) { this.#policy = p.data; this.#policyHash = sha256(canonical(p.data)); this.#base = entriesOf(p.data); this.#clauses = clauseIndex(p.data.clauses); this.#keep = keepSet(p.data.keep); this.#harmless = keepRes(p.data.keep); } else this.#bad = "POLICY_INVALID"; }
    this.#vault = new MatterVault(this.run_id, this.#policy?.vault_minutes, this.#now);
  }
  /** Local use only. Never send the result to a model, a log or another tool. */
  rehydrate(text: string): ReturnType<MatterVault["rehydrate"]> { return this.#vault.rehydrate(text); }
  /** Ends the run. After this nothing can be restored. */
  close(): void { this.#vault.destroy(); this.#learned.clear(); }

  /** Calls run one at a time, so the same calls in the same order always give the same tokens. */
  redact(out: Outbound): Promise<Result> { const job = this.#queue.then(() => this.#run(out)); this.#queue = job.catch(() => undefined); return job; }

  async #run(x: Outbound): Promise<Result> {
    const channel = x.channel ?? "llm_api", mode = channel === "outreach" ? "strip" as const : x.mode ?? "tokenize", reasons = new Map<Reason, number>(), counts: Receipt["entity_counts"] = {}, add = (r: Reason, n = 1): void => { if (n) reasons.set(r, (reasons.get(r) ?? 0) + n); };
    let input: string | null = null, payload: Json = null, files: Result["sanitized_attachments"] = [], released: number[] = [], used: Receipt["override"] = null, learned = new Map(this.#learned), vault: MatterVault | null = null;
    try {
      if (this.#bad || !this.#policy) throw new Stop(this.#bad ?? "POLICY_MISSING"); if (channel !== "llm_api" && channel !== "outreach") throw new Stop("INPUT_INVALID"); const policy = this.#policy;
      const attachments = (x.attachments ?? []).map((a) => ({ name: a.name, bytes: Uint8Array.from(a.bytes) })), body = cleanJson(x.payload);
      input = sha256(canonical({ payload: body, attachments: attachments.map((a) => [a.name, sha256(a.bytes)]) })); vault = this.#vault.clone(); const v = vault;
      const over = x.override === undefined || x.override === null ? null : checkOverride(x.override, { run_id: this.run_id, channel, input_sha256: input, policy_sha256: this.#policyHash! }, policy, this.#now()); if (x.override && !over) add("OVERRIDE_INVALID");
      const allow = new Set<string>(over?.claims.allows ?? []), opened = new Set<string>(), soft = (r: (typeof OVERRIDABLE)[number], n: number): void => { if (n && allow.has(r)) opened.add(r); else add(r, n); };

      // 1. Attachments: text is redacted like the payload, everything else needs the gate or a signature
      const texts: string[] = [];
      for (const [i, a] of attachments.entries()) {
        let t: string | null = null;
        if (this.#o.gate) { let g; try { g = await this.#o.gate.process(a.bytes); } catch { g = null; } if (g?.status === "PASS" && typeof g.text === "string") t = g.text.replace(TOKEN, (k) => v.adopt(k)); else if (g) { add("GATE_NOT_PASSED"); continue; } else { add("GATE_NOT_PASSED"); continue; } }
        else if (TEXT_FILE.test(a.name)) try { t = new TextDecoder("utf-8", { fatal: true }).decode(a.bytes); if (/[\0\uFFFD]/.test(t) || t.startsWith("%PDF")) t = null; } catch { t = null; }
        if (t === null) { soft("RAW_ATTACHMENT", 1); released.push(i); } else texts.push(normalize(t));
      }

      // 2. What the whole payload gives away about names
      const strings: { text: string; key: string | null }[] = []; walk(body, null, (s, key) => { strings.push({ text: s, key }); }); const all = [...strings.map((s) => s.text), ...texts], joined = all.join("\n");
      if (joined.length > MAX) throw new Stop("INPUT_TOO_LARGE"); if (joined.includes(FILL)) throw new Stop("INPUT_INVALID"); if (/[A-Za-z0-9+/_-]{1000}/.test(joined)) throw new Stop("ENCODED_CONTENT"); // no such word exists
      // Tokens of this run may come back in a later prompt. Any other token could not be told from ours.
      add("EXISTING_TOKENS", (joined.match(TOKEN) ?? []).filter((t) => !v.has(t)).length); const masked = all.map(mask);
      add("MIXED_ALPHABETS", mixed(joined)); for (const t of masked) { const e = encoded(t); add("ENCODED_CONTENT", e.hidden + e.file); }
      // Field names stay out of this scan, or { privileged: ..., confidential: ... } would read as a header.
      soft("PRIVILEGE_MARKER", markers(masked.join("\n")) + attachments.reduce((n, a) => n + markers(normalize(a.name)), 0));
      const note = (e: Entry): void => { const old = learned.get(e.owner); if (!old || old.rank < e.rank) learned.set(e.owner, e); };
      for (const s of strings) { const c = s.key === null ? null : classOfKey(s.key); if (c && ["CLIENT_NAME", "COUNTERPARTY", "COUNSEL_INFO", "UNLISTED_NAME"].includes(c) && /\p{L}{2}/u.test(s.text) && s.text.length <= 100) note(entryOf({ name: s.text, aliases: [] }, c, 3)); }
      for (const t of masked) for (const e of learn(t, this.#keep, this.#harmless)) note(e);
      if (this.#o.ner) try { for (const f of nerSchema.parse(await this.#o.ner(masked.join("\n")))) { if (!joined.includes(f.text)) throw new Error(); note(entryOf({ name: f.text, aliases: [] }, f.class, 3)); } } catch { add("NER_FAILED"); }
      // A listed name wins over a guess about the same words.
      const listed = new Set(this.#base.map((e) => e.owner)), rules: Rules = { entries: [...this.#base, ...[...learned.values()].filter((e) => !listed.has(e.owner) && !this.#keep.has(e.owner))], clauses: this.#clauses, keep: this.#keep };

      // 3. Replace
      const same = new Map<string, string>(); // one value, one class
      const swap = (text: string, key: string | null): string => {
        const hidden = mask(text); let spans: Span[] = detect(hidden, rules); const whole = key === null ? null : classOfKey(key);
        if (whole && /[\p{L}\p{N}]/u.test(hidden.replaceAll(FILL, "")) && !hidden.includes(FILL) && (whole !== "FINANCIAL_AMOUNT" || /\d/.test(hidden)) && !this.#keep.has(text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""))) { const only = spans.length === 1 && spans[0]!.start === 0 && spans[0]!.end === text.length && spans[0]!.rank >= 3; if (!only) spans = [{ start: 0, end: text.length, cls: whole, owner: text.toLowerCase(), rank: 3 }]; }
        let res = "", at = 0;
        for (const s of spans) { const value = text.slice(s.start, s.end); counts[s.cls] = (counts[s.cls] ?? 0) + 1; if (s.cls === "UNLISTED_NAME" && policy.unlisted_names === "block") add("UNLISTED_NAME"); res += text.slice(at, s.start); at = s.end; if (mode === "strip") res += "[REDACTED]"; else { const t = same.get(`${s.cls} ${s.owner} ${value}`) ?? v.token(s.cls, value, s.owner); same.set(`${s.cls} ${s.owner} ${value}`, t); res += t; } }
        res += text.slice(at); if (mode === "strip") return res.replace(TOKEN, "[REDACTED]");
        // Proof that nothing was lost: the tokens lead back to exactly what went in.
        if (v.rehydrate(res).text !== v.rehydrate(text).text) throw new Stop("INTERNAL_ERROR"); return res;
      };
      payload = map(body, null, (s, key) => typeof s === "string" ? swap(s, key) : key !== null && classOfKey(key) ? swap(String(s), key) : /\d{9}/.test(String(s)) ? swap(String(s), null) : s, (k) => { if (detect(k, rules, true).length || termsLeft(k, rules.entries)) add("SENSITIVE_KEY"); });
      files = texts.map((t, i) => ({ name: `attachment-${i + 1}.txt`, text: swap(t, null) }));

      // 4. Second look at what would leave, as one text, so a name split over two fields is seen too
      const final: string[] = []; walk(payload, null, (s) => final.push(s)); final.push(...files.map((f) => f.text)); const rest = final.map(mask);
      add("RESIDUAL_MATCH", rest.reduce((n, t) => n + detect(t, rules, true).length, 0)); add("TERM_REMAINS", termsLeft(rest.join(" ").replaceAll("[REDACTED]", FILL), rules.entries) + termsLeft(this.run_id, rules.entries));
      if (this.#o.guard && !reasons.size) { let g; try { g = await this.#o.guard(structuredClone(payload)); } catch { g = null; } if (g?.status !== "PASS" || canonical(g.payload) !== canonical(payload)) add("GUARD_NOT_PASSED"); }
      if (over && opened.size) used = { approver_id: over.claims.approver_id, allows: [...opened].sort(), signed_at: over.claims.signed_at, expires_at: over.claims.expires_at };
    } catch (e) { if (e instanceof Stop) add(e.code, e.count); else add(e instanceof VaultError ? "VAULT_UNAVAILABLE" : "INTERNAL_ERROR"); }

    const blocked = reasons.size > 0, found = Object.values(counts).some((n) => n! > 0), risk_level: RiskLevel = blocked ? "BLOCKED" : found || used ? "TOKENIZED" : "CLEAR", list = [...reasons].map(([code, count]) => ({ code, count }));
    if (blocked) { payload = null; files = []; released = []; } else { this.#vault.replaceWith(vault!); this.#learned = learned; } // a blocked payload leaves no trace
    const receipt: Receipt = { schema: "shadow-ai/receipt@1.0.0", engine: ENGINE, run_id: this.run_id, channel, mode, risk_level, input_sha256: input, output_sha256: blocked ? null : sha256(canonical({ payload, attachments: files })), policy_sha256: this.#policyHash, entity_counts: counts, reasons: list, override: blocked ? null : used };
    const can = blocked && input !== null && list.every((r) => (OVERRIDABLE as readonly string[]).includes(r.code)) && Object.keys(this.#policy?.approvers ?? {}).length > 0;
    return { risk_level, sanitized_payload: payload, sanitized_attachments: files, released_attachments: released, redaction_map_ref: !blocked && mode === "tokenize" && found ? this.#vault.ref : null, entity_counts: counts, reasons: list, receipt,
      override_request: can ? { schema: "shadow-ai/override-request@1.0.0", run_id: this.run_id, channel, input_sha256: input!, policy_sha256: this.#policyHash!, allows: list.map((r) => r.code).sort() as OverrideRequest["allows"], max_hours: this.#policy!.max_override_hours } : null };
  }
}

const mask = (t: string): string => t.replace(TOKEN, (k) => FILL.repeat(k.length));
/** A plain copy with normalised text. Anything that is not JSON is refused. */
function cleanJson(v: unknown, depth = 0): Json {
  if (depth > 60) throw new Stop("INPUT_INVALID"); if (v === null || typeof v === "boolean") return v; if (typeof v === "string") return normalize(v);
  if (typeof v === "number") { if (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))) throw new Stop("INPUT_INVALID"); return v; }
  if (Array.isArray(v)) return v.map((x) => cleanJson(x, depth + 1));
  if (typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v) as null)) { const e = Object.entries(v).map(([k, x]) => [normalize(k), cleanJson(x, depth + 1)] as const); if (new Set(e.map(([k]) => k)).size !== e.length || e.some(([k]) => k === "__proto__")) throw new Stop("INPUT_INVALID"); return Object.fromEntries(e); }
  throw new Stop("INPUT_INVALID");
}
function walk(v: Json, key: string | null, f: (s: string, key: string | null) => void): void { if (typeof v === "string") f(v, key); else if (Array.isArray(v)) v.forEach((x) => { walk(x, key, f); }); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k, f); }
function map(v: Json, key: string | null, f: (s: string | number, key: string | null) => string | number, name: (k: string) => void): Json {
  if (typeof v === "string" || typeof v === "number") return f(v, key); if (Array.isArray(v)) return v.map((x) => map(x, key, f, name));
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => { name(k); return [k, map(x, k, f, name)]; })) : v;
}
/** Takes the payload out of an automation-payload-guard result. Anything but PASS is refused. */
export function fromGuard(r: { status: string; payload?: unknown }): Json { if (r.status !== "PASS" || r.payload === undefined) throw new Error("automation-payload-guard did not pass this payload."); return r.payload as Json; }

export * from "./override.js";
export * from "./schemas.js";
export { MatterVault, type Rehydrated } from "./vault.js";
