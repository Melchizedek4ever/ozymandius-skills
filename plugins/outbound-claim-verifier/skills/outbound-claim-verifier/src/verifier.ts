// The gate. APPROVED comes out only if every claim is grounded and every other check passed. Any doubt or error ends in a stop.
import { absolutes, findAll, LINK, otherLanguage, PROOF_CUE, PRAISE, quotes, type Sentence, sentencesOf, speaksOfUs, STATUS, unknownNames, viewOf, wordsOf } from "./extractor.js";
import { Evidence, type Indexed, loadRegistry, loose, nameHits, plainText, type Range, RegistryError } from "./registry.js";
import { type BlockReason, type Claim, type ClaimClass, type ClaimReason, type ClaimStatus, type Disposition, type Draft, draftHash, draftSchema, ENGINE, type Issue, type Part, type Receipt, type RecordType, type Result, type Span } from "./schemas.js";

/** Fits PrivilegeGate of privilege-redaction-gate. */
export interface PrivilegeGateLike { process(bytes: Uint8Array): Promise<{ status: string; text: string | null }> }
/** Fits MatterRedactor of shadow-ai-matter-redactor. */
export interface MatterRedactorLike { redact(out: { payload: string; channel: "outreach" }): Promise<{ risk_level: string; entity_counts: Partial<Record<string, number>>; reasons: readonly { code: string }[] }> }
export interface VerifyOptions {
  registry: unknown; /** Hash of the registry that was approved, kept where the agent cannot change it. */ pin?: string;
  gate?: PrivilegeGateLike; redactor?: MatterRedactorLike; now?: () => number; /** Life of an approval. 24 by default, 168 at most. */ valid_hours?: number;
}
/** Kinds that every business email holds. Everything else these two tools find is a leak. */
const GATE_FINE = new Set(["PERSON", "ORG", "ADDRESS", "EMAIL", "PHONE", "NUMBER"]), REDACTOR_FINE = new Set(["UNLISTED_NAME", "FINANCIAL_AMOUNT", "CONTACT_INFO"]);
const TOKEN = /\[(?:[A-Z]+_)*([A-Z]+(?:_[A-Z]+)*)_(?:\d{2,}|[A-Z]{1,3})(?:\.\d+)?\]/g;
const DEADLINE = /\b(?:until|till|ends?|ending|expires?|expiring|by|before|deadline|through|closes?|closing|register|join us|valid|last day)\b/i, MEET = /\b(?:call|chat|meet|meeting|demo|free|available|availability|calendar|speak|talk|slot|works? for you|catch up)\b/i, OFFER = /\b(?:offer|price|pricing|discount|deal|expires?|until|save|sale|promo\w*)\b/i;
const REWRITE: Record<ClaimClass, readonly RecordType[]> = { METRIC_OR_ROI: ["case_study", "product_spec", "third_party_stat"], CLIENT_PROOF: ["case_study"], CAPABILITY_OR_SLA: ["product_spec"], PRICING_OR_TERMS: ["rate_card"], COMPLIANCE_OR_LEGAL: ["attestation"], TEMPORAL_ASSERTION: ["rate_card", "product_spec", "case_study"] };
const CLASS_OF: Record<RecordType, ClaimClass> = { case_study: "CLIENT_PROOF", rate_card: "PRICING_OR_TERMS", attestation: "COMPLIANCE_OR_LEGAL", product_spec: "CAPABILITY_OR_SLA", third_party_stat: "METRIC_OR_ROI" };
const WHEN = /\b(?:(?:last|this|past|next) (?:week|month|quarter|year|spring|summer|autumn|fall|winter)|yesterday|overnight|recently|within days)\b/gi;
/** A promise without a figure is still a promise. */
const GAIN = /\b(?:cut(?:s|ting)?|reduc\w+|lower(?:s|ed|ing)?|sav(?:es?|ed|ings?)|increas\w+|grow(?:s|ing)?|boost\w*|rais(?:es?|ed|ing)|improv\w+|gain(?:s|ed)?|better|faster)\b/i;
const over = (a: Range, b: Range): boolean => a.start < b.end && b.start < a.end, inside = (a: Range, b: Range): boolean => a.start >= b.start && a.end <= b.end;
const blank = (t: string, r: Range): string => t.slice(0, r.start) + t.slice(r.start, r.end).replace(/[^\n]/g, "\u0001") + t.slice(r.end);

const luhn = (s: string): boolean => { let sum = 0; [...s].reverse().forEach((c, i) => { const n = Number(c) * (i % 2 ? 2 : 1); sum += n > 9 ? n - 9 : n; }); return sum % 10 === 0; };
const iban = (s: string): boolean => { let r = 0; for (const c of (s.slice(4) + s.slice(0, 4)).toUpperCase()) for (const d of String(parseInt(c, 36))) r = (r * 10 + Number(d)) % 97; return r === 1; };
function personal(t: string): Range[] {
  const out: Range[] = [], add = (re: RegExp, ok: (s: string) => boolean = () => true): void => { for (const m of t.matchAll(re)) if (ok(m[0])) out.push({ start: m.index, end: m.index + m[0].length }); };
  add(/(?<![^\s@<>"'(),;:[\]\u0001])[^\s@<>"'(),;:[\]\u0001]+[ ]?(?:@|\[at\]|\(at\))[ ]?[\p{L}\p{N}-]+(?:(?:\.|[ ]?[[(]dot[\])][ ]?)[\p{L}\p{N}-]+)+/giu); add(/(?<![\d-])\d{3}[- ]\d{2}[- ]\d{4}(?![\d-])/g); add(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, (s) => luhn(s.replace(/\D/g, ""))); add(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g, (s) => iban(s.replace(/ /g, "")));
  add(/(?<![\w.])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ ]?|\d{2,4}[ .-])\d{3,4}[ .-]\d{3,4}(?![\w-])/g); add(/(?<!\w)\+\d[\d ()./-]{6,20}\d/g); add(/\b(?:date of birth|dob|born on|ssn|social security|passport|national id|driver'?s? licen[cs]e)\b[^\n]{0,20}\d/gi); return out;
}
const PLACEHOLDER = /\{\{[^}\n]{0,80}\}\}|\{[a-z_ ]{2,40}\}|<<[^>\n]{1,60}>>|%[A-Z_]{3,40}%|\[(?=[^\]\n]{0,60}\p{L})[^\][\n]{1,60}\](?!\()|\b(?:TODO|TBD|TBC|FIXME|lorem ipsum)\b|\bX{1,3}(?:%|x\b)|[$€£]X+\b|\b(?:X{2,}|N)\s(?:%|percent)|\bINSERT [A-Z]{2,}/giu;
const OPT_OUT = /\b(?:unsubscribe|opt(?:ing)?[- ]?out|(?:reply|respond|answer|write back|text)\b[^.\n]{0,30}\b(?:stop|no|remove|unsubscribe)|(?:rather|prefer) not (?:to )?(?:hear|receive|get)|take you off|remove (?:me|you)|no longer (?:want|wish))\b/i, BY_REPLY = /\b(?:reply|respond|answer|write back|email us|let me know|tell me)\b/i;

export async function verifyOutbound(rawDraft: unknown, o: VerifyOptions): Promise<Result> {
  const clock = (o.now ?? Date.now)(), now = Number.isFinite(clock) ? clock : Date.now(), seen = new Set<string>(), claims: Claim[] = [], issues: Issue[] = [], used = new Map<string, string>(), hooks: Receipt["hooks"] = []; let draft: Draft | null = null, sha: string | null = null, ev: Evidence | null = null;
  const issue = (code: BlockReason, span: Span | null = null, detail: string | null = null): void => { const k = [code, span?.part, span?.start, detail].join(); if (!seen.has(k) && issues.length < 1000) { seen.add(k); issues.push({ code, span, detail }); } };
  try {
    if (now !== clock) throw new Error("clock");
    const d = draftSchema.safeParse(rawDraft); if (d.success) { draft = d.data; sha = draftHash(draft); } else { const i = d.error.issues[0]; issue("DRAFT_INVALID", null, `${i?.path.join(".") || "draft"}: ${i?.message ?? "does not fit"}`.slice(0, 200)); }
    try { ev = loadRegistry(o.registry, o.pin ?? null, now); } catch (e) { if (e instanceof RegistryError) issue(e.code, null, e.detail); else throw e; }
    if (draft && ev) { const texts = examine(draft, ev, claims, issue, used, now); await askHooks(texts, o, hooks, issue); }
  } catch { issue("INTERNAL_ERROR"); }
  const n = (s: ClaimStatus): number => claims.filter((c) => c.status === s).length, disposition: Disposition = issues.length || n("FORBIDDEN_CLAIM") || !draft || !ev ? "BLOCKED" : n("UNVERIFIED") ? "NEEDS_CITATION_REWRITE" : "APPROVED";
  const counts = new Map<string, number>(); for (const c of [...issues.map((i) => i.code), ...claims.flatMap((c) => c.reason ? [c.reason] : [])]) counts.set(c, (counts.get(c) ?? 0) + 1);
  const hours = Math.min(168, Math.max(0.01, o.valid_hours ?? 24)), ends = ev ? Math.min(now + hours * 3_600_000, ...[ev.reg.expires_on, ...used.values()].map((x) => Date.parse(`${x}T23:59:59.999Z`))) : 0;
  const receipt: Receipt = { schema: "outbound-claims/receipt@1.0.0", engine: ENGINE, disposition, draft_sha256: sha, channel: draft?.channel ?? null, registry_id: ev?.reg.registry_id ?? null, registry_sha256: ev?.sha ?? null, registry_pinned: Boolean(ev && o.pin), recipients_checked: Boolean(ev && draft?.to?.length), checked_at: new Date(now).toISOString(), valid_until: disposition === "APPROVED" ? new Date(ends).toISOString() : null,
    claims: { grounded: n("GROUNDED"), unverified: n("UNVERIFIED"), forbidden: n("FORBIDDEN_CLAIM") }, evidence_ids: [...used.keys()].sort(), reasons: [...counts].map(([code, count]) => ({ code, count })), hooks };
  return { disposition, claims, issues, receipt };
}

type Report = (code: BlockReason, span?: Span | null, detail?: string | null) => void;
/** Checks every part. Returns the texts for the other tools, without names and contact details that are approved. */
function examine(draft: Draft, ev: Evidence, claims: Claim[], issue: Report, used: Map<string, string>, now: number): string[] {
  const parts: [Part, string][] = [["subject", draft.subject ?? ""], ["preheader", draft.preheader ?? ""], ["body", draft.body]], out: string[] = [], recipients = new Set(draft.recipient_names.flatMap((x) => wordsOf(plainText(x)).map((w) => w.w.toLowerCase())));
  if (!/[\p{L}\p{N}]/u.test(draft.body)) issue("DRAFT_EMPTY"); let optOut = false, way = false, address = false;
  for (const [part, raw] of parts) {
    if (!raw) continue; const v = viewOf(raw), whole: Range = { start: 0, end: raw.length }; for (const p of v.problems) issue(p, { part, ...whole });
    const spanOf = (r: Range): Span => ({ part, start: v.at[r.start] ?? 0, end: v.to[Math.max(r.start, r.end - 1)] ?? raw.length }); let t = v.text;
    // The sender's own address and contacts are no claims and no leak.
    for (const own of [ev.reg.sender.postal_address, ...ev.reg.sender.contacts]) if (own) for (const m of [...t.matchAll(loose(own))]) { if (own === ev.reg.sender.postal_address && part === "body") address = true; if (part === "body" && /@|:\/\/|www\./.test(own)) way ||= OPT_OUT.test(t.slice(Math.max(0, m.index - 120), m.index + m[0].length + 60)); t = blank(t, { start: m.index, end: m.index + m[0].length + (/^\/?(?=\s|$)/.exec(t.slice(m.index + m[0].length))?.[0].length ?? 0) }); }
    if (part === "body") { optOut = OPT_OUT.test(v.text); way ||= [...v.text.matchAll(LINK)].some((m) => OPT_OUT.test(v.text.slice(Math.max(0, m.index - 120), m.index + m[0].length + 60))) || v.text.split("\n").some((l) => OPT_OUT.test(l) && BY_REPLY.test(l)); }
    const upper = raw.normalize("NFKC").replace(/\p{Cf}/gu, ""); for (const m of upper.matchAll(TOKEN)) issue("MATTER_TOKEN", null, `${m[1]} token in the ${part}`); for (const m of upper.matchAll(/\[REDACTED\]/gi)) issue("MATTER_TOKEN", null, `${m[0]} in the ${part}`);
    for (const re of ev.patterns) for (const m of t.matchAll(re)) issue("MATTER_TOKEN", spanOf({ start: m.index, end: m.index + m[0].length }), "internal number");
    for (const m of t.matchAll(PLACEHOLDER)) if (!/^\[(?:[A-Z]+_)+(?:\d{2,}|[A-Z]{1,3})(?:\.\d+)?\]$|^\[REDACTED\]$/i.test(m[0])) issue("PLACEHOLDER_LEFT", spanOf({ start: m.index, end: m.index + m[0].length }));
    const hide: Range[] = personal(t); for (const r of hide) issue("PERSONAL_DATA", spanOf(r)); for (const re of [TOKEN, ...ev.patterns]) for (const m of t.matchAll(re)) hide.push({ start: m.index, end: m.index + m[0].length });
    for (const r of hide) t = blank(t, r); const sentences = sentencesOf(t); if (otherLanguage(t, sentences)) issue("LANGUAGE_NOT_SUPPORTED", { part, ...whole });
    if (sentences.some((s) => s.text.length > 5000)) { issue("DRAFT_INVALID", { part, ...whole }, "one sentence is longer than 5,000 characters"); continue; }
    for (const s of sentences) judge(s, part, draft, ev, recipients, claims, used, spanOf, now, t);
    let clean = t; for (const n of ev.named) if (n.rec.customer.may_name && ev.valid(n.rec)) for (const r of nameHits(clean, n.names)) clean = blank(clean, r); out.push(clean.replace(/\u0001/g, " "));
  }
  // Names that may never leave are looked for in the whole text, across lines.
  for (const [part, raw] of parts) { const v = viewOf(raw), named = ev.named.filter((n) => !n.rec.customer.may_name && !ev.named.some((m) => m.rec.customer.may_name && ev.valid(m.rec) && m.rec.customer.names.some((x) => n.rec.customer.names.includes(x))));
    const add = (r: Range, reason: ClaimReason, rec: Indexed | null): void => { const span: Span = { part, start: v.at[r.start]!, end: v.to[r.end - 1]! }, s = sentencesOf(v.text).find((x) => over(x, r)) ?? r, near = rec && ev.valid(rec.rec) ? rec : null; for (let i = claims.length - 1; i >= 0; i--) if (claims[i]!.span.part === part && claims[i]!.class === "CLIENT_PROOF" && over(claims[i]!.span, span)) claims.splice(i, 1); claims.push({ id: "", class: "CLIENT_PROOF", status: "FORBIDDEN_CLAIM", reason, span, sentence_span: { part, start: v.at[s.start]!, end: v.to[s.end - 1]! }, text: null, evidence_id: null, suggested_rewrite: near?.fact.wording ?? null, rewrite_evidence_id: near?.rec.id ?? null }); };
    const taken: Range[] = []; for (const r of nameHits(v.text, ev.confidential)) { taken.push(r); add(r, "CONFIDENTIAL_NAME", null); } for (const n of named) for (const r of nameHits(v.text, n.names)) if (!taken.some((x) => over(x, r))) { taken.push(r); add(r, "NAME_NOT_PERMITTED", ev.facts.find((f) => f.rec === n.rec) ?? null); }
    // A forbidden sentence must not be quoted by its other claims either.
    for (const c of claims) if (c.span.part === part && c.text !== null && taken.some((r) => v.at[r.start]! < c.span.end && c.span.start < v.to[r.end - 1]!)) c.text = null; }
  const order: Part[] = ["subject", "preheader", "body"]; claims.sort((a, b) => order.indexOf(a.span.part) - order.indexOf(b.span.part) || a.span.start - b.span.start || a.span.end - b.span.end).forEach((c, i) => { c.id = `C${i + 1}`; });

  // Who it is from, who it goes to, and how to stop it
  const own = new Set(ev.reg.sender.contacts.map((c) => c.toLowerCase())); for (const a of [draft.from, draft.headers["Reply-To"]]) if (a && !own.has(a.toLowerCase())) issue("SENDER_NOT_APPROVED", null, "from or Reply-To is not in sender.contacts");
  for (const a of draft.to ?? []) { const l = a.toLowerCase(); if (ev.suppressed.has(l) || ev.suppressed.has(l.slice(l.lastIndexOf("@")))) issue("RECIPIENT_OPTED_OUT", null, `recipient ${draft.to!.indexOf(a) + 1}`); }
  const head = draft.headers["List-Unsubscribe"], ways = head === undefined ? [] : head.split(",").map((x) => x.trim()), good = ways.length > 0 && ways.every((w) => /^<(?:https:\/\/[^\s<>]+\.[^\s<>]+|mailto:[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>$/.test(w)), post = draft.headers["List-Unsubscribe-Post"];
  if (head !== undefined && !good) issue("OPT_OUT_INVALID", null, "List-Unsubscribe must hold <https://...> or <mailto:...>"); if (post !== undefined && (post !== "List-Unsubscribe=One-Click" || !ways.some((w) => w.startsWith("<https:")))) issue("OPT_OUT_INVALID", null, "List-Unsubscribe-Post needs the value List-Unsubscribe=One-Click and an https address");
  if (draft.channel === "cold_email") { if (!optOut) issue("OPT_OUT_MISSING"); else if (!way && !good) issue("OPT_OUT_INVALID", null, "the text names no link and no reply that works"); if (!ev.reg.sender.postal_address || !address) issue("POSTAL_ADDRESS_MISSING"); }
  return out;
}

function judge(s: Sentence, part: Part, draft: Draft, ev: Evidence, recipients: ReadonlySet<string>, claims: Claim[], used: Map<string, string>, spanOf: (r: Range) => Span, now: number, shown: string): void {
  const text = s.text, mine: { r: Range; cls: ClaimClass; status: ClaimStatus }[] = [], who = ev.subjects(text), whole: Range = { start: 0, end: text.length }, abs = (r: Range): Range => ({ start: r.start + s.start, end: r.end + s.start }), today = new Date(now).toISOString().slice(0, 10);
  const put = (cls: ClaimClass, r: Range, status: ClaimStatus, reason: ClaimReason | null, by: Indexed | null, near: Indexed | null = null, rewrite = true): void => {
    if (by) used.set(by.rec.id, by.rec.valid_until); const fix = status === "GROUNDED" || !rewrite ? null : ev.rewrite(text, near, REWRITE[cls], who), a = abs(r); mine.push({ r, cls, status });
    claims.push({ id: "", class: cls, status, reason, span: spanOf(a), sentence_span: spanOf(abs(whole)), text: shown.slice(a.start, a.end).replace(/\u0001+/g, "[hidden]"), evidence_id: by?.rec.id ?? null, suggested_rewrite: fix?.fact.wording ?? null, rewrite_evidence_id: fix?.rec.id ?? null });
  };
  const same = ev.verbatim(text), quoted = (r: Range): Indexed | null => same.find((x) => inside(r, x))?.by ?? null, found = findAll(text), greeting = /^(?:hi|hey|hello|dear)\b[^,.!?:]{0,50}[,!:]?$/i.test(text), grounded: Indexed[] = same.map((x) => x.by);
  const bad = absolutes(text); for (const r of bad) put("COMPLIANCE_OR_LEGAL", r, "FORBIDDEN_CLAIM", "ABSOLUTE_GUARANTEE", null);
  for (const c of found) {
    if (bad.some((b) => over(b, c))) continue; if (c.key.startsWith("legal status") && found.some((f) => f.kind === "framework") && /certif|accredit|complian|audit|attest|licen|approv/.test(c.key)) continue; // judged together with the framework
    const past = c.date !== undefined && c.date.to < today;
    if (c.kind === "date" && past && DEADLINE.test(text.slice(Math.max(0, c.start - 40), c.start))) { put(c.cls, c, "UNVERIFIED", "STALE_DATE", null); continue; }
    const q = quoted(c); if (q) { put(c.cls, c, "GROUNDED", null, q); continue; }
    if (c.kind === "date" && (MEET.test(text) || (!past && /\?$/.test(text))) && !OFFER.test(text)) { if (past) put(c.cls, c, "UNVERIFIED", "STALE_DATE", null); continue; } // a proposed date, not a claim
    const g = ev.ground(c, text, found, who); if (g.ok) { grounded.push(g.by); put(c.cls, c, "GROUNDED", null, g.by); continue; }
    const old = past && c.date!.to < new Date(now - 365 * 86_400_000).toISOString().slice(0, 10); put(c.cls, c, "UNVERIFIED", g.reason === "NO_EVIDENCE" && old ? "STALE_DATE" : g.reason, null, g.near);
  }
  for (const x of same) if (!mine.some((m) => m.status === "GROUNDED" && inside(m.r, x))) put(CLASS_OF[x.by.rec.type], x, "GROUNDED", null, x.by);

  // "Last year" next to a result is a claim as well.
  if (who.length || grounded.some((f) => f.rec.type === "case_study" || f.rec.type === "third_party_stat")) for (const m of text.matchAll(WHEN)) { const r = { start: m.index, end: m.index + m[0].length }; if (!quoted(r) && !grounded.some((f) => f.text.toLowerCase().includes(m[0].toLowerCase()))) put("TEMPORAL_ASSERTION", r, "UNVERIFIED", "NO_EVIDENCE", null, grounded.find((f) => f.rec.type === "case_study") ?? null); }

  // Customers and quotations
  const low = (w: string): string => w.toLowerCase().replace(/'s$/, ""), known = (w: string): boolean => ev.safeWords.has(low(w)) || recipients.has(low(w)), name = (w: string): boolean => ev.nameWords.has(low(w)) || recipients.has(low(w)), free = (r: Range): boolean => !who.some((w) => over(w, r));
  const rest = same.reduce((t, x) => blank(t, x), text), named = new Set(who.map((w) => w.rec)); for (const rec of named) if (rec?.type === "case_study" && rec.customer.may_name) {
    const at = who.find((w) => w.rec === rec)!; if (quoted(at) && !ev.missing(rest, [...grounded, ...ev.facts.filter((f) => f.rec === rec)], name).length && !ev.widened(rest, [])) { if (!mine.some((m) => m.cls === "CLIENT_PROOF")) put("CLIENT_PROOF", at, "GROUNDED", null, quoted(at)); } else {
      const facts = ev.facts.filter((f) => f.rec.type === "case_study" && f.rec.customer.names.some((n) => rec.customer.names.includes(n))), live = facts.filter((f) => ev.valid(f.rec));
      if (!live.length) { put("CLIENT_PROOF", at, "UNVERIFIED", rec.status === "approved" ? "EVIDENCE_EXPIRED" : "EVIDENCE_NOT_APPROVED", null); continue; }
      const miss = ev.missing(rest, [...live, ...grounded], (w) => name(w) || who.some((x) => wordsOf(text.slice(x.start, x.end)).some((y) => y.w.toLowerCase().replace(/'s$/, "") === w.toLowerCase().replace(/'s$/, "")))).filter((m) => !found.some((f) => over(f, m))); const wide = ev.widened(rest, live); if (miss.length) put("CLIENT_PROOF", { start: miss[0]!.start, end: miss.at(-1)!.end }, "UNVERIFIED", "NOT_IN_EVIDENCE", null, live[0]); else if (wide) put("CLIENT_PROOF", wide, "UNVERIFIED", "STRONGER_THAN_EVIDENCE", null, live[0]); else put("CLIENT_PROOF", at, "GROUNDED", null, live[0]!);
    }
  }
  if (!greeting) for (const r of unknownNames(text, known)) if (free(r) && !quoted(r) && !found.some((f) => over(f, r))) put("CLIENT_PROOF", r, "UNVERIFIED", "UNKNOWN_NAME", null);
  // A partner on the list of allowed names is not a customer.
  for (const n of ev.reg.allowed_names) for (const m of text.matchAll(loose(n))) { const r = { start: m.index, end: m.index + m[0].length }; if (PRAISE.test(text.slice(r.end)) && !quoted(r)) put("CLIENT_PROOF", r, "UNVERIFIED", "NO_EVIDENCE", null); }
  for (const r of quotes(text)) { const w = wordsOf(text.slice(r.start, r.end)).map((x) => x.w.toLowerCase()).join(" "), by = ev.facts.find((f) => f.rec.type === "case_study" && ev.valid(f.rec) && ` ${f.words.join(" ")} `.includes(` ${w} `)); if (by) { if (!mine.some((m) => m.cls === "CLIENT_PROOF")) put("CLIENT_PROOF", r, "GROUNDED", null, by); } else put("CLIENT_PROOF", r, "UNVERIFIED", "NO_EVIDENCE", null); }
  const cue = PROOF_CUE.exec(text); if (cue && !mine.some((m) => m.cls === "CLIENT_PROOF") && !quoted({ start: cue.index, end: cue.index + cue[0].length })) put("CLIENT_PROOF", { start: cue.index, end: cue.index + cue[0].length }, "UNVERIFIED", "NO_EVIDENCE", null);

  // What we say about ourselves: every word that carries meaning must be in the evidence
  if (!greeting && !who.length && speaksOfUs(text, draft.channel, part, ev.ours)) {
    const specs = ev.facts.filter((f) => f.rec.type === "product_spec" && ev.valid(f.rec)); let best = ev.missing(rest, grounded, name), by: Indexed | null = null; const all = best.length;
    for (const f of specs) { const m = ev.missing(rest, [f, ...grounded], name); if (m.length < best.length) { best = m; by = f; } }
    const wide = ev.widened(rest, by ? [by, ...grounded] : grounded), gain = GAIN.exec(rest), facts = by ? [by, ...grounded] : grounded;
    const status = found.some((f) => f.kind === "framework"), miss = best.filter((m) => !mine.some((x) => over(x.r, m)) && !(status && text.slice(m.start, m.end).match(STATUS))); if (miss.length) put("CAPABILITY_OR_SLA", { start: miss[0]!.start, end: miss.at(-1)!.end }, "UNVERIFIED", best.length < all ? "NOT_IN_EVIDENCE" : "NO_EVIDENCE", null, by);
    else if (wide && by && !mine.some((m) => m.status !== "GROUNDED")) put("CAPABILITY_OR_SLA", wide, "UNVERIFIED", "STRONGER_THAN_EVIDENCE", null, by);
    else if (gain && !mine.some((m) => m.status !== "GROUNDED") && !facts.some((f) => GAIN.test(f.text))) put("CAPABILITY_OR_SLA", { start: gain.index, end: gain.index + gain[0].length }, "UNVERIFIED", "NO_EVIDENCE", null, by); else if (by && !mine.some((m) => m.cls === "CAPABILITY_OR_SLA")) put("CAPABILITY_OR_SLA", whole, "GROUNDED", null, by);
  }
}

async function askHooks(texts: readonly string[], o: VerifyOptions, hooks: Receipt["hooks"], issue: Report): Promise<void> {
  const text = texts.join("\n\n"); if (!text.trim()) return;
  if (o.gate) try {
    const r = await o.gate.process(new TextEncoder().encode(text)); hooks.push("privilege-redaction-gate"); if (r?.status !== "PASS" || typeof r.text !== "string") issue("PRIVILEGE_GATE_HIT", null, "the gate did not pass the text");
    else { const kinds = [...new Set([...r.text.matchAll(TOKEN)].map((m) => m[0].slice(1).replace(/_(?:\d{2,}|[A-Z]{1,3})(?:\.\d+)?\]$/, "")))].filter((k) => !GATE_FINE.has(k)); if (kinds.length) issue("PRIVILEGE_GATE_HIT", null, kinds.sort().join(", ")); }
  } catch { issue("HOOK_FAILED", null, "privilege-redaction-gate"); }
  if (o.redactor) try {
    const r = await o.redactor.redact({ payload: text, channel: "outreach" }); hooks.push("shadow-ai-matter-redactor"); if (r.risk_level !== "CLEAR" && r.risk_level !== "TOKENIZED") issue("MATTER_REDACTOR_HIT", null, r.reasons.map((x) => x.code).sort().join(", ").slice(0, 200));
    else { const kinds = Object.entries(r.entity_counts).filter(([k, n]) => (n ?? 0) > 0 && !REDACTOR_FINE.has(k)).map(([k]) => k); if (kinds.length) issue("MATTER_REDACTOR_HIT", null, kinds.sort().join(", ")); }
  } catch { issue("HOOK_FAILED", null, "shadow-ai-matter-redactor"); }
}

export * from "./dispatch.js";
export { registryHash } from "./registry.js";
export * from "./schemas.js";
