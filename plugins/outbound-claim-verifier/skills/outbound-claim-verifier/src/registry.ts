// The pinned evidence: loading it, and deciding whether a claim is in it.
import { absolutes, contentOf, findAll, type Found, frameworkKey, stem, STATUS, viewOf, wordsOf } from "./extractor.js";
import { type BlockReason, canonical, type ClaimClass, type ClaimReason, type EvidenceRecord, type Fact, type RecordType, type Registry, registrySchema, sha256 } from "./schemas.js";

export const plainText = (s: string): string => viewOf(s).text;
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), squash = (s: string): string => plainText(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Finds a name in any case, spacing and punctuation. */
export const loose = (name: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${plainText(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(esc).join("[^\\p{L}\\p{N}]{0,4}")}(?![\\p{L}\\p{N}])`, "giu");
export interface Range { start: number; end: number }
const hits = (t: string, res: readonly RegExp[]): Range[] => res.flatMap((re) => [...t.matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length })));
/** Like hits, and also inside links and joined words such as GlobexDeal2026. */
export function nameHits(t: string, names: readonly { res: RegExp; folded: string }[]): Range[] {
  const out = hits(t, names.map((n) => n.res)), deep = names.filter((n) => n.folded.length >= 5);
  if (deep.length) for (const m of t.matchAll(/\S+/g)) { const f = m[0].toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); if (deep.some((n) => f.includes(n.folded)) && !out.some((o) => o.start < m.index + m[0].length && m.index < o.end)) out.push({ start: m.index, end: m.index + m[0].length }); }
  for (const m of t.matchAll(/(?<![\p{L}\p{N}])(?:\p{L}[\s._\-/|]{1,3}){3,80}\p{L}(?![\p{L}\p{N}])/gu)) { const f = m[0].toLowerCase().replace(/[^\p{L}]/gu, ""); if (names.some((n) => n.folded.length >= 4 && f.includes(n.folded)) && !out.some((o) => o.start < m.index + m[0].length && m.index < o.end)) out.push({ start: m.index, end: m.index + m[0].length }); }
  return out;
}
const matcher = (n: string): { res: RegExp; folded: string } => ({ res: loose(n), folded: squash(n) });

export interface Indexed { rec: EvidenceRecord; fact: Fact; text: string; found: Found[]; words: string[]; vocab: Set<string>; about: RegExp[] }
export class RegistryError extends Error { constructor(readonly code: BlockReason, readonly detail: string) { super(code); } }
const UP = /\b(?:increas\w*|grew|grow\w*|more|boost\w*|rais\w+|higher|lift\w*|up|gain\w*|improv\w*|faster|doubl\w*|tripl\w*|add(?:ed|s)?)\b/i, DOWN = /\b(?:cut\w*|reduc\w*|fewer|less|lower\w*|sav\w+|decreas\w*|drop\w*|down|shrank|shrink\w*|slash\w*|halv\w*|fell|declin\w*)\b/i;
const direction = (s: string): "up" | "down" | null => { const u = UP.test(s), d = DOWN.test(s); return u === d ? null : u ? "up" : "down"; };
/** From one person's result to a rule for everybody, or to a promise. */
const WIDER = /\b(?:every|all|always|each|any|average|averages|typical(?:ly)?|usually|consistently|routinely|you'll|you'd|you (?:will|can|could|would|might|may)|your \w+ (?:will|can)|we'll|we (?:will|can)|will|expect|guarante\w+)\b/i;
const NOT = /\b(?:not|never|didn't|don't|doesn't|won't|hasn't|haven't|wasn't|weren't|isn't|failed to|without)\b/i;
/** "All", "always" and the like turn a fact into a larger one. */
const TOTAL = /\b(?:all|always|never|every|only|any(?! ?time)|entire(?:ly)?|completely|none|no)\b/gi;
const SPLIT = /,\s|;|\s-\s|[()]|\b(?:and|while|but|plus)\b/gi;
export function segment(s: string, at: number): Range { let start = 0, end = s.length; for (const m of s.matchAll(SPLIT)) { if (m.index + m[0].length <= at) start = m.index + m[0].length; else if (m.index >= at) { end = m.index; break; } } return { start, end }; }

const TYPES: Record<ClaimClass, readonly RecordType[]> = { METRIC_OR_ROI: ["case_study", "product_spec", "third_party_stat"], CLIENT_PROOF: ["case_study"], CAPABILITY_OR_SLA: ["product_spec", "case_study"], PRICING_OR_TERMS: ["rate_card"], COMPLIANCE_OR_LEGAL: ["attestation"], TEMPORAL_ASSERTION: ["case_study", "product_spec", "rate_card", "attestation", "third_party_stat"] };
/** How far a fact got before it failed. The best failure is the one to report. */
const STEPS: ClaimReason[] = ["NO_EVIDENCE", "FIGURE_DIFFERS", "TERMS_DIFFER", "WRONG_SUBJECT", "NOT_ATTRIBUTED", "OPPOSITE_DIRECTION", "STRONGER_THAN_EVIDENCE", "STATUS_WORD_NOT_APPROVED", "EVIDENCE_NOT_APPROVED", "EVIDENCE_EXPIRED"];
export type Verdict = { ok: true; by: Indexed } | { ok: false; reason: ClaimReason; near: Indexed | null };
export interface Subject { name: string; rec: EvidenceRecord | null; start: number; end: number }

export class Evidence {
  readonly facts: Indexed[]; readonly sha: string; readonly today: string;
  readonly named: { rec: Extract<EvidenceRecord, { type: "case_study" }>; names: { res: RegExp; folded: string }[] }[];
  readonly confidential; readonly suppressed: Set<string>; readonly safeWords = new Set<string>(); /** Words of approved names only. */ readonly nameWords = new Set<string>(); readonly ours: RegExp; readonly patterns: RegExp[];
  constructor(readonly reg: Registry, now: number) {
    this.sha = registryHash(reg); this.today = new Date(now).toISOString().slice(0, 10);
    const bad = (why: string): never => { throw new RegistryError("REGISTRY_INVALID", why); };
    if (this.today > reg.expires_on) throw new RegistryError("REGISTRY_EXPIRED", `expired on ${reg.expires_on}`);
    const ids = new Set<string>(); for (const r of reg.records) { if (ids.has(r.id)) bad(`${r.id}: this id is used twice`); ids.add(r.id); if (r.approved_on > r.valid_until) bad(`${r.id}: approved after it ran out`); }
    const secret = [...reg.confidential_names, ...reg.records.flatMap((r) => r.type === "case_study" && !r.customer.may_name ? r.customer.names : [])].map(matcher); reg.records.forEach((r, i) => { if (nameHits(r.id.replace(/[-_.]/g, " "), secret).length || nameHits(r.id, secret).length) bad(`record ${i + 1}: the id holds a name that may not be used, and ids are shown in results`); });
    this.facts = reg.records.flatMap((rec) => rec.facts.map((fact, i): Indexed => {
      const text = plainText(fact.wording), found = findAll(text), here = (n: readonly string[]): boolean => hits(text, n.map(loose)).length > 0, at = `${rec.id}, fact ${i + 1}`;
      if (rec.type === "case_study") { const c = rec.customer; if (!c.may_name && nameHits(text, c.names.map(matcher)).length) bad(`${at}: the wording names a customer that may not be named`); if (!(c.may_name && here(c.names)) && !(c.describe_as && here([c.describe_as]))) bad(`${at}: the wording must say whose result it is, by name or with describe_as`); }
      if (rec.type === "third_party_stat" && !here(rec.cite)) bad(`${at}: the wording must name its source`); if (rec.type === "attestation" && !here(rec.names)) bad(`${at}: the wording must name the attestation`);
      if (rec.type === "rate_card" && !found.some((f) => f.cls === "PRICING_OR_TERMS")) bad(`${at}: the wording holds no price or term`);
      if (found.some((f) => f.key.includes("unreadable"))) bad(`${at}: a figure in the wording cannot be read`); if (absolutes(text).length) bad(`${at}: the wording holds an absolute guarantee`);
      return { rec, fact, text, found, words: wordsOf(text).map((w) => w.w.toLowerCase()), vocab: new Set([text, ...fact.about, ...(rec.type === "attestation" ? [...rec.names, ...rec.says] : [])].flatMap((x) => contentOf(plainText(x)))), about: fact.about.map(loose) };
    }));
    // Two prices for the same thing and period: nobody can say which one is right.
    const prices = new Map<string, string>(); for (const f of this.facts) if (f.rec.type === "rate_card" && this.valid(f.rec)) for (const x of f.found) if (x.kind === "figure" && x.key.startsWith("money|")) { const [, v, unit] = x.key.split("|"), k = `${f.fact.about.map(squash).sort().join()}|${unit}`, was = prices.get(k); if (was !== undefined && was !== v) throw new RegistryError("REGISTRY_CONFLICT", `${f.rec.id}: another current price exists for ${f.fact.about[0]}`); prices.set(k, v!); }
    this.named = reg.records.flatMap((rec) => rec.type === "case_study" ? [{ rec, names: rec.customer.names.map(matcher) }] : []); this.confidential = reg.confidential_names.map(matcher); this.suppressed = new Set(reg.suppressed.map((x) => x.toLowerCase()));
    for (const n of [...reg.allowed_names, ...reg.sender.names]) for (const w of wordsOf(plainText(n))) { this.safeWords.add(w.w.toLowerCase()); this.nameWords.add(w.w.toLowerCase()); }
    for (const f of this.facts) if (f.rec.type !== "case_study" && f.rec.type !== "third_party_stat" && this.valid(f.rec)) for (const w of wordsOf([f.text, ...f.fact.about].join(" "))) this.safeWords.add(w.w.toLowerCase());
    for (const f of this.facts) if (f.rec.type === "third_party_stat" && this.valid(f.rec)) for (const c of f.rec.cite) for (const w of wordsOf(plainText(c))) this.safeWords.add(w.w.toLowerCase());
    this.ours = new RegExp(reg.sender.names.map((n) => loose(n).source).join("|"), "iu"); this.patterns = reg.matter_patterns.map((p) => new RegExp(`(?<![\\p{L}\\p{N}])${[...p].map((c) => c === "#" ? "\\d" : /[-\s/_.]/.test(c) ? "[-\\s/_.]?" : esc(c)).join("")}(?![\\p{L}\\p{N}])`, "giu"));
  }
  valid(r: EvidenceRecord): boolean { return r.status === "approved" && r.approved_on <= this.today && this.today <= r.valid_until; }
  #state(r: EvidenceRecord): ClaimReason | null { return this.valid(r) ? null : r.status === "approved" && r.approved_on <= this.today ? "EVIDENCE_EXPIRED" : "EVIDENCE_NOT_APPROVED"; }

  /** Approved sentences that stand in this one word for word. */
  verbatim(s: string): (Range & { by: Indexed })[] {
    const w = wordsOf(s), low = w.map((x) => x.w.toLowerCase()), out: (Range & { by: Indexed })[] = [];
    for (const f of this.facts) if (this.valid(f.rec) && f.words.length) for (let i = 0; i + f.words.length <= low.length; i++) if (low[i] === f.words[0] && f.words.every((x, k) => low[i + k] === x)) {
      const start = w[i]!.start, end = w[i + f.words.length - 1]!.end, a = findAll(s).filter((x) => x.end > start && x.start < end).map((x) => `${x.key}${x.strong}`).join(), b = f.found.map((x) => `${x.key}${x.strong}`).join();
      if (a === b) out.push({ start, end: end + (/^%/.test(s.slice(end)) ? 1 : 0), by: f }); // the words leave out signs such as % and $
    }
    return out;
  }
  subjects(s: string): Subject[] { return this.named.flatMap((n) => hits(s, n.names.map((x) => x.res)).map((r) => ({ name: n.rec.customer.names[0]!, rec: n.rec, ...r }))).sort((a, b) => a.start - b.start); }

  /** Is this figure, date or term of sentence `s` in the evidence, about the same thing and the same customer? */
  ground(c: Found, s: string, all: readonly Found[], who: readonly Subject[]): Verdict {
    let best: { step: number; near: Indexed | null } = { step: 0, near: null }; const fail = (r: ClaimReason, f: Indexed): null => { const step = STEPS.indexOf(r); if (step > best.step) best = { step, near: f }; return null; };
    const seg = segment(s, c.start), part = s.slice(seg.start, seg.end), local = this.facts.some((f) => hits(part, f.about).length), about = (f: Indexed): boolean => hits(local ? part : s, f.about).length > 0;
    const inSeg = who.filter((w) => w.start >= seg.start && w.end <= seg.end), before = who.filter((w) => w.end <= c.start), owner = inSeg[0] ?? before.at(-1) ?? who[0] ?? null;
    const types = c.kind === "term" && c.key.startsWith("encryption") ? ["attestation", "product_spec"] : TYPES[c.cls], [kind, value, unit] = c.key.split("|");
    const check = (f: Indexed): Indexed | null => {
      const r = f.rec; if (!types.includes(r.type)) return null;
      const same = f.found.filter((x) => x.key === c.key && (c.kind !== "framework")); let mine = same[0];
      if (c.kind === "framework") {
        if (r.type !== "attestation" || !r.names.some((n) => frameworkKey(plainText(n)) === c.key)) return null;
        const says = new Set([...r.says, f.text].flatMap((x) => (plainText(x).match(STATUS) ?? []).map(stem))); if ((s.match(STATUS) ?? []).some((w) => !says.has(stem(w)))) return fail("STATUS_WORD_NOT_APPROVED", f);
      } else if (c.kind === "term") { if (!mine) return null; }
      else {
        if (!mine) { if (!about(f)) return null; if (f.found.some((x) => { const [k, v, u] = x.key.split("|"); return k === kind && v === value && u !== unit; })) return fail("TERMS_DIFFER", f); return f.found.some((x) => x.kind === c.kind && x.key.split("|")[0] === kind) ? fail("FIGURE_DIFFERS", f) : null; }
        mine = same.find((x) => x.strong) ?? mine; if (!about(f)) return fail("WRONG_SUBJECT", f);
      }
      if (r.type === "case_study") { const c1 = r.customer, described = Boolean(c1.describe_as) && hits(s, [loose(c1.describe_as!)]).length > 0; if (owner ? owner.rec?.type !== "case_study" || !owner.rec.customer.names.some((n) => c1.names.some((m) => squash(m) === squash(n))) : !described) return fail("NOT_ATTRIBUTED", f); }
      else if (owner && c.cls !== "PRICING_OR_TERMS" && c.kind !== "framework") return fail("NOT_ATTRIBUTED", f); // a general fact is not this customer's result
      if (r.type === "third_party_stat" && !hits(s, r.cite.map(loose)).length) return fail("NOT_ATTRIBUTED", f);
      if (mine && c.kind === "figure") {
        const seg2 = segment(f.text, mine.start), d1 = direction(part), d2 = direction(f.text.slice(seg2.start, seg2.end)); if (d1 && d2 && d1 !== d2 && kind !== "money") return fail("OPPOSITE_DIRECTION", f); if (NOT.test(part) !== NOT.test(f.text.slice(seg2.start, seg2.end))) return fail("OPPOSITE_DIRECTION", f);
        if (c.strong && !mine.strong) return fail("STRONGER_THAN_EVIDENCE", f); const w = WIDER.exec(s); if (w && (r.type === "case_study" || r.type === "third_party_stat") && !f.words.join(" ").includes(w[0].toLowerCase())) return fail("STRONGER_THAN_EVIDENCE", f);
        // "40% in 30 days": the time must belong to the same result as the figure next to it.
        if (kind === "time") { const others = all.filter((x) => x.kind === "figure" && !x.key.startsWith("time|") && x.key !== c.key && !x.key.startsWith("money|") === !c.key.startsWith("money|")); if (others.length && !others.some((o) => f.found.some((x) => x.key === o.key))) return fail("WRONG_SUBJECT", f); }
      }
      const state = this.#state(r); return state ? fail(state, f) : f;
    };
    let by: Indexed | null = null; for (const f of this.facts) { by = check(f); if (by) return { ok: true, by }; }
    return { ok: false, reason: STEPS[best.step]!, near: best.near };
  }

  /** Words of `s` that none of these facts holds. */
  missing(s: string, facts: readonly Indexed[], known: (w: string) => boolean): Range[] { const v = new Set(facts.flatMap((f) => [...f.vocab])); return wordsOf(s).filter((w) => { const c = contentOf(w.w); return c.length > 0 && !c.every((x) => v.has(x)) && !known(w.w); }); }
  /** Words such as "all" and "never" that the facts do not hold. */
  widened(s: string, facts: readonly Indexed[]): Range | null { const m = [...s.matchAll(TOTAL)].find((x) => !facts.some((f) => f.words.includes(x[0].toLowerCase()))); return m ? { start: m.index, end: m.index + m[0].length } : null; }
  /** An approved sentence for the same subject, or null. It is never a guess. */
  rewrite(s: string, near: Indexed | null, types: readonly RecordType[], who: readonly Subject[]): Indexed | null {
    if (near && this.valid(near.rec)) return near; if (this.#last.s !== s) this.#last = { s, found: new Map() }; // one sentence can hold many claims
    const k = `${near ? this.facts.indexOf(near) : ""}|${types.join()}`; let r = this.#last.found.get(k); if (r === undefined) this.#last.found.set(k, r = this.#search(s, near, types, who)); return r;
  }
  #last: { s: string; found: Map<string, Indexed | null> } = { s: "", found: new Map() };
  #search(s: string, near: Indexed | null, types: readonly RecordType[], who: readonly Subject[]): Indexed | null {
    const wanted = new Set([...contentOf(s), ...(near?.fact.about ?? []).flatMap((a) => contentOf(plainText(a)))]), ids = new Set(who.map((w) => w.rec?.id)); let best: Indexed | null = null, top = 0;
    for (const f of this.facts) { if (!this.valid(f.rec) || !types.includes(f.rec.type)) continue; const score = (hits(s, f.about).length ? 3 : 0) + (near && near.rec.type === f.rec.type && f.fact.about.some((a) => near.fact.about.some((b) => squash(a) === squash(b))) ? 4 : 0) + (ids.has(f.rec.id) ? 2 : 0) + [...f.vocab].filter((v) => wanted.has(v)).length; if (score > top && score >= 3) { best = f; top = score; } }
    return best;
  }
  static typesFor(c: ClaimClass): readonly RecordType[] { return TYPES[c]; }
}

export const registryHash = (r: unknown): string => sha256(`outbound-claims:registry:v1\n${canonical(registrySchema.parse(r))}`);
export function loadRegistry(raw: unknown, pin: string | null, now: number): Evidence {
  if (raw === undefined || raw === null) throw new RegistryError("REGISTRY_MISSING", "no evidence registry was given");
  const p = registrySchema.safeParse(raw); if (!p.success) { const i = p.error.issues[0]; throw new RegistryError("REGISTRY_INVALID", `${i?.path.join(".") || "file"}: ${i?.message ?? "does not fit"}`.slice(0, 200)); }
  if (pin !== null && registryHash(p.data) !== pin) throw new RegistryError("REGISTRY_PIN_MISMATCH", "this is not the registry that was pinned"); return new Evidence(p.data, now);
}
