// Text in, spans out. Nothing here prints, stores or sends anything.
import { COMMON, STATES, STREETS } from "./lexicon.js";
import type { EntityClass, ListedName, Policy } from "./schemas.js";

/** rank: 4 listed, 3 labelled, 2 pattern, 1 heuristic. The higher one names the span. */
export interface Span { start: number; end: number; cls: EntityClass; owner: string; rank: number }

/** One reading for look-alikes: full-width letters, odd spaces, hidden characters. Detection, output and restoring all use this text. */
export const normalize = (raw: string): string => raw.normalize("NFKC").replace(/\r\n?/g, "\n").replace(/[\p{Cf}\u{E0000}-\u{E007F}]/gu, "").replace(/\p{Zs}/gu, " ").replace(/[\u2028\u2029\u0085]/g, "\n").replace(/\p{Nd}/gu, (c) => { let z = c.codePointAt(0)!; if (z < 128) return c; let d = 0; while (d < 9 && /\p{Nd}/u.test(String.fromCodePoint(z - 1))) { z--; d++; } return String(d); });
/** Accents off, same length, so positions stay the same. */
const flat = (s: string): string => s.replace(/[^\x00-\x7f]/g, (c) => { const b = c.normalize("NFD").replace(/\p{M}/gu, ""); return b.length === 1 ? b : c; }).replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u2010-\u2015\u2212]/g, "-");
const squash = (s: string): string => flat(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), set = (s: string): Set<string> => new Set(s.trim().split(/\s+/));

// ---------- Lists ----------

const SUFFIX = "(?:Incorporated|Inc|L\\.?L\\.?C|L\\.?L\\.?P|P\\.?L\\.?L\\.?C|Ltd|Limited|Corporation|Corp|Company|Co|PLC|plc|GmbH|AG|KG|S\\.?A\\.?S?|B\\.?V|N\\.?V|S\\.?r\\.?l|S\\.?p\\.?A|Pty|Oy|AB|SE|LP|PC)", ENDING = new RegExp(`[, ]+${SUFFIX}\\.?$`, "i");
export interface Entry { cls: EntityClass; owner: string; rank: number; res: RegExp[]; folded: string[] }
const loose = (term: string, flags: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${flat(term).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(esc).join("[^\\p{L}\\p{N}\\n]{0,3}\\n?[^\\p{L}\\p{N}\\n]{0,3}")}(?![\\p{L}\\p{N}])`, flags);
const special = (w: string): boolean => w.length >= 3 && !COMMON.has(w.toLowerCase()) && !EXTRA.has(w.toLowerCase());

/** Full names match in any case and spacing. A surname or first word alone must be capitalised, or "may" and "reed" would vanish from every text. */
export function entryOf(n: ListedName, cls: EntityClass, rank = 4): Entry {
  const forms = [n.name, ...n.aliases].map(normalize), res = forms.map((f) => loose(f, "giu")), folded = forms.map(squash);
  for (const f of forms) {
    const bare = f.replace(ENDING, "").trim(), company = n.kind === "company" || bare !== f, parts = flat(bare).split(/\s+/).map((p) => p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
    if (company && bare !== f) { res.push(loose(bare, "giu")); folded.push(squash(bare)); }
    if (parts.length > 1) for (const p of company ? [parts[0]!] : [parts[0]!, parts.at(-1)!]) if (special(p) && /^\p{Lu}/u.test(p)) res.push(new RegExp(`(?<![\\p{L}\\p{N}])(?:${esc(p)}|${esc(p.toUpperCase())})(?![\\p{L}\\p{N}])`, "gu"));
  }
  return { cls, owner: squash(n.name), rank, res, folded: folded.filter((f) => f.length >= 5) };
}
export function entriesOf(p: Policy): Entry[] {
  const all = (names: readonly ListedName[], cls: EntityClass): Entry[] => names.map((n) => entryOf(n, cls)), plain = (t: string): Entry => ({ cls: "MATTER_ID", owner: squash(t), rank: 4, res: [loose(normalize(t), "giu")], folded: squash(t).length >= 5 ? [squash(t)] : [] });
  return [...all(p.clients, "CLIENT_NAME"), ...all(p.counterparties, "COUNTERPARTY"), ...all(p.counsel, "COUNSEL_INFO"), ...p.matter_ids.map(plain), ...p.blocklist.map(plain),
    ...p.matter_patterns.map((t): Entry => ({ cls: "MATTER_ID", owner: "", rank: 4, folded: [], res: [new RegExp(`(?<![\\p{L}\\p{N}])${[...t].map((c) => c === "#" ? "\\d" : /[-\s/_.]/.test(c) ? "[-\\s/_.]?" : esc(c)).join("")}(?![\\p{L}\\p{N}])`, "giu")] }))];
}

// ---------- Patterns ----------

const CUR = "(?:US\\$|C\\$|A\\$|[$€£¥₦₹₿]|(?:USD|EUR|GBP|CHF|CAD|AUD|JPY|NGN|INR|SEK|NOK|DKK|PLN|SGD|HKD|ZAR|AED|USDC|USDT|BTC|ETH)(?![A-Za-z]))", NUM = "\\d(?:[\\d.,' ]{0,24}\\d)?", SCALE = "(?:\\s?(?:k|m|mm|bn|million|billion|thousand|hundred)\\b)?", PER = "(?:\\s?(?:/|per|an|a)\\s?(?:hours?|hrs?|days?|months?|years?|matter)\\b)?";
const ONE = "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)";
const MONEY_WORD = "(?:dollars?|euros?|pounds?|francs?|yen|naira|rupees?|cents?|bucks|percent|per cent|basis points)", FEE = "(?:fees?|rates?|retainers?|settle(?:ment|d|s)?|offers?|offered|demands?|caps?|capped|prices?|damages|budget|deposit|escrow|earn-?outs?|payments?|paid|pay|owes?|invoiced?|billed|valuation|consideration|amounts?|total|reserves?|walk-?away|bottom line|exposure|ceiling|floor)";
const LAB = "[ \\t]*(?:(?:no|nos|number|num|id|ref|reference|is|was)\\b\\.?|[:=#.-])?[ \\t]*(?:(?:no|number|id|is)\\b\\.?|[:=#])?[ \\t]*\\n?[ \\t]*", VAL = "(?=[A-Za-z0-9./:_-]*\\d)[A-Za-z0-9](?:[A-Za-z0-9]|[./:_-](?=[A-Za-z0-9]))+";
const STREET = `${STREETS}|${STREETS.toUpperCase()}`;
const p = (cls: EntityClass, rank: number, src: string, flags = "i"): [EntityClass, number, RegExp] => [cls, rank, new RegExp(src, `gdu${flags}`)];
const PATTERNS = [
  p("COURT_DOCKET", 3, `\\b(?:case|docket|index|cause|civil action|appeal|claim|petition|proceeding)[ \\t]*(?:nos?\\b\\.?|number\\b|num\\b\\.?|#|:)${LAB}(?<v>${VAL})`),
  p("COURT_DOCKET", 3, "\\b\\d{1,2}:\\d{2}-?[a-z]{2,4}-?\\d{2,6}(?:-[a-z]{1,4})*\\b"), p("COURT_DOCKET", 2, "\\b(?:\\d{2,4}|[A-Z]{1,3})[- ]?(?:CV|CR|CIV|CRIM|BK|MDL|AP|MC)[- ]?\\d{2,8}(?:[-/]\\d{1,8})?\\b"), p("COURT_DOCKET", 2, "\\[\\d{4}\\][ ](?:\\d+[ ])?[A-Z]{2,6}(?:[ ][A-Za-z]{2,5})?[ ]\\d{1,5}(?:[ ]\\([A-Za-z]{2,6}\\))?", ""), p("COURT_DOCKET", 2, "\\b[CT][-\u2011]\\d{1,4}/\\d{2}(?:[ ]P)?\\b", ""),
  p("MATTER_ID", 3, `\\b(?:matter|file|engagement|client-matter|client/matter|our ref|your ref|our file|deal)[ \\t]*(?:nos?\\b\\.?|number\\b|num\\b\\.?|id\\b|code\\b|ref\\b\\.?|#|:)${LAB}(?<v>${VAL})`), p("MATTER_ID", 2, "\\b[A-Z]{2,6}[-/]\\d{2,6}(?:[-/][A-Z0-9]{1,8}){1,3}\\b", ""),
  p("TAX_OR_GOV_ID", 3, `\\b(?:ssn|social security|ein|itin|tin|tax(?:payer)?(?: id(?:entification)?)?|vat|passport|driver'?s? licen[cs]e|licen[cs]e|national insurance|nino|utr|bvn|nin|a-number|alien registration|company registration|registration|account|acct|routing|iban|swift|sort code)(?![a-z])${LAB}(?<v>(?=[A-Za-z0-9 -]*\\d)[A-Za-z0-9](?:[A-Za-z0-9]|[ -](?=[A-Za-z]{0,2}\\d)){3,33})`),
  p("TAX_OR_GOV_ID", 2, "(?<![\\d-])\\d{3}[- ]\\d{2}[- ]\\d{4}(?![\\d-])"), p("TAX_OR_GOV_ID", 2, "(?<![\\d-])\\d{2}-\\d{7}(?![\\d-])"), p("TAX_OR_GOV_ID", 2, "\\b[A-Z]{2}\\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\\b", ""), p("TAX_OR_GOV_ID", 2, "\\b[A-Z]{2,3}[ ]?\\d{8,12}[A-Z]?\\b", ""), p("TAX_OR_GOV_ID", 2, "\\b[A-Z]{2}[ ]?\\d{2}[ ]?\\d{2}[ ]?\\d{2}[ ]?[A-D]\\b", ""), p("TAX_OR_GOV_ID", 2, "(?<![\\d.,])(?:\\d(?:[ -]?\\d){8,30}|\\d{7,8})(?![\\d]|[.,]\\d)"),
  p("CONTACT_INFO", 2, "[^\\s@<>\"'(),;:]{1,80}[ ]?(?:@|\\[at\\]|\\(at\\))[ ]?[\\p{L}\\p{N}-]{1,63}(?:(?:\\.|[ ]?[\\[(]dot[\\])][ ]?)[\\p{L}\\p{N}-]{1,63}){1,5}"), p("CONTACT_INFO", 2, "\\b(?:https?://|www\\.)[^\\s<>\"')\\]]{3,300}"), p("CONTACT_INFO", 2, "(?<![\\d.,/-])(?:\\+\\d{1,3}[ .-]?)?\\(?\\d{2,5}\\)?[ .-]\\d{3,4}[ .-]?\\d{3,6}(?![\\d/-])"), p("CONTACT_INFO", 2, "\\+\\d[\\d ()./-]{6,20}\\d"),
  p("CONTACT_INFO", 2, `\\b\\d{1,6}[A-Za-z]?[ ](?:[NSEW]\\.?[ ])?(?:[A-Z0-9][\\p{L}\\p{N}.'-]*[ ]){1,4}(?:${STREET})\\b\\.?(?:,?[ ]+(?:Apt|Suite|Ste|Unit|Floor|Room)\\.?[ ]*#?[\\w-]+)?(?:,?[ ]+[A-Z][\\p{L}.'-]*(?:[ ][A-Z][\\p{L}.'-]*){0,3},?[ ]+(?:${STATES})\\b\\.?(?:[ ]+\\d{5}(?:-\\d{4})?)?)?`, ""),
  p("COUNSEL_INFO", 3, `\\b(?:state )?bar(?: association)?[ \\t]*(?:no\\b\\.?|number\\b|#|id\\b)${LAB}(?<v>${VAL})`),
  p("FINANCIAL_AMOUNT", 2, `${CUR}[ ]?-?${NUM}${SCALE}${PER}`), p("FINANCIAL_AMOUNT", 2, `\\b${NUM}${SCALE}[ ]?(?:${CUR}|${MONEY_WORD}\\b)${PER}`), p("FINANCIAL_AMOUNT", 2, "(?<![\\d.,])\\d[\\d.,]{0,20}(?:[ ]\\d/\\d)?[ ]?%"), p("FINANCIAL_AMOUNT", 2, `\\b${NUM}(?:[ ]?(?:k|mm|bn)\\b|[ ](?:million|billion|thousand)\\b)${PER}`),
  p("FINANCIAL_AMOUNT", 2, `\\b${ONE}(?:(?:[ -]|[ ]and[ ])${ONE}){0,12}(?:[ -]and[ -]a[ -]half)?[ -]${MONEY_WORD}\\b${PER}`), p("FINANCIAL_AMOUNT", 2, `\\b${NUM}[ ]?(?:/|per|an)[ ]?(?:hours?|hrs?)\\b`), p("FINANCIAL_AMOUNT", 2, `\\b(?:one|two)[- ](?:third|quarter|half)s?[ ](?:contingen|of (?:the|any) (?:recovery|settlement|proceeds))\\w*`),
  p("FINANCIAL_AMOUNT", 3, `\\b${FEE}\\b[^.\\n\\d]{0,40}(?<![\\p{L}\\d/$€£¥-])(?<v>\\d(?:[\\d,.']{0,18}\\d)(?:[ ]?[km]\\b)?)(?![\\d/-]|[ ](?:days?|hours?|weeks?|months?|years?)\\b)`),
  p("FINANCIAL_AMOUNT", 3, `\\b${FEE}\\b[^.\\n\\d]{0,30}?\\b(?<v>${ONE}(?:(?:[ -]|[ ]and[ ])${ONE}){1,12})\\b(?![ ](?:days?|hours?|weeks?|months?|years?)\\b)`),
  p("CONFIDENTIAL_CLAUSE", 3, "\\[(?<t>confidential|clause|excerpt)\\](?<v>[^\\[]{1,20000})\\[/\\k<t>\\]"),
] as const;

// ---------- Names ----------

const EXTRA = set(`share shares stock asset assets merger acquisition diligence indemnity escrow earn-out earnout nda spa loi mou sow msa sla gdpr ccpa kyc aml ip ai llm api url json html faq roi eod eta iso ebitda gaap ifrs vat iban ssn ein itin tin utr nino llms gpt claude chatgpt openai anthropic gemini copilot
summarize summarise summarized draft redraft rewrite write explain list compare check find identify extract translate outline prepare create give tell show make turn use using provide describe suggest propose consider analyze analyse assess evaluate highlight flag note remember ignore avoid include exclude return respond answer focus keep remove add update edit shorten expand convert classify rank sort generate help assume imagine act acting rephrase proofread polish simplify
opposing local outside lead cite handle build run test code debug fix deploy python javascript typescript react node pandas numpy sql java rust linux windows docker github aws azure android ios css xml yaml markdown regex top bottom ndas apis faqs hi hello hey dear thanks thank yes no ok okay sure perhaps maybe also besides additionally consequently hence likewise namely regardless instead rather quite very just even still already soon once twice then than unless whether whenever wherever whichever whoever whose whom some many most few several every either neither none nothing something anything everything someone anyone everyone nobody one's our ours us me mine him hers theirs
background goal goals task tasks context tone audience format output input example examples instructions instruction prompt constraints requirement requirements steps role user assistant system subject body heading title topic reason reasons result results option options risk risks benefit benefits key main points point summary details detail deadline deadlines date dates time times version final urgent strictly strategy position negotiation negotiations
recently previously currently initially originally specifically generally typically usually especially particularly importantly however nevertheless nonetheless whereupon thereof therein thereto hereto hereunder thereunder hereinafter notwithstanding provided providing subject except other others another
last long short good best better worse worst great small large big full partial early late open old right wrong true false real own sign signs signed signing offer offers offered discuss discussed ask asks asked want wants wanted need needs needed know known think believe expect expects plan plans send sends reply replies contact contacts call calls met meet said says told agreed agree refuse refused reject rejected accept accepted pay pays paid owe owes owed settle settles settled filed files filing`);
const WORD = "\\p{Lu}[\\p{L}\\p{N}]*(?:['&.-][\\p{L}\\p{N}]+)*", DOTTED = `(?:(?:\\p{Lu}|Mr|Mrs|Ms|Dr|St|Jr|Sr|Inc|Ltd|Co|Corp)\\.(?=[ ])|${WORD})`, SEQ = new RegExp(`(?<![\\p{L}\\p{N}])${DOTTED}(?:(?:[ ]|,[ ](?=${SUFFIX}\\b)|[ ](?:&|of|and|de|del|la|van|von|der|den|bin|al|el|da|di)[ ])${DOTTED}){0,7}`, "gu");
const NAME = `${WORD}(?:(?:[ ]|,[ ](?=${SUFFIX}\\b)|[ ](?:&|of|de|del|la|van|von|der|bin|al|da|di)[ ])${WORD}){0,5}(?:,?[ ]${SUFFIX}\\b\\.?)?`, GLUE = "(?:[ \\t]*(?:names?|is|are|was|:|,|-|=|\\())*[ \\t]*\\n?[ \\t]*(?:the[ ]|our[ ])?(?:(?:Mr|Mrs|Ms|Dr|Prof)\\.?[ ])?";
const ci = (s: string): string => s.replace(/\\.|[a-z]/g, (c) => c.length > 1 ? c : `[${c}${c.toUpperCase()}]`);
const ROLES: [EntityClass, string][] = [
  ["COUNSEL_INFO", "(?:(?:opposing|lead|local|outside|general|co-?|in-house)[ -]?)?(?:counsel|attorneys?|lawyers?|solicitors?|barristers?|law firm|paralegal)(?: for)?"], ["CLIENT_NAME", "(?:our |the |new |former )?(?:clients?|insured)|on behalf of|we represent|we act for|representing|retained by|engaged by"],
  ["COUNTERPARTY", "plaintiffs?|defendants?|respondents?|petitioners?|claimants?|appellants?|appellees?|opposing party|adverse party|counter-?party|other side|buyer|seller|purchaser|target|landlord|tenant|licensor|licensee|borrower|lender|vendor|supplier|debtor|creditor|versus|against"],
];
const LABELS = ROLES.map(([cls, src]) => ({ cls, near: new RegExp(`(?<![\\p{L}\\p{N}])(?:${ci(src)})(?![\\p{L}])${GLUE}(?<v>${NAME})`, "gdu"), line: new RegExp(`(?<![\\p{L}\\p{N}])(?:${ci(src)})(?:[ ][Nn]ames?)?[ \\t]*[:=][ \\t]*(?<v>[\\p{L}][\\p{L}'.&-]*(?:,?[ ][\\p{L}'.&-]+){0,4})[ \\t]*(?=\\n|$|[,;(|])`, "gdu") }));
const TITLED = new RegExp(`(?<![\\p{L}])(?:Mr|Mrs|Ms|Miss|Dr|Prof|Hon|Judge|Justice)\\.?[ ](?<v>${WORD}(?:[ ]${WORD}){0,2})`, "gdu"), ESQ = new RegExp(`(?<v>${WORD}(?:[ ]${WORD}\\.?){1,3}),?[ ](?:Esq|J\\.?D|K\\.?C|Q\\.?C)\\b`, "gdu"), CAPTION = new RegExp(`(?<a>${NAME})[ ](?:v|vs)\\.?[ ](?<b>${NAME})`, "gdu");
const dull = (w: string): boolean => { const l = flat(w).toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$|'s$/gu, ""); return l.length < 2 || COMMON.has(l) || EXTRA.has(l) || /(?:tions?|sions?|ness|ities|ity)$/.test(l) || /^(?:of|de|del|la|van|von|der|den|bin|al|el|da|di)$/.test(l); };

/** Cuts ordinary words off both ends. Returns null if nothing is left. */
function trim(text: string, start: number, end: number): { start: number; end: number; words: string[] } | null {
  const parts = [...text.slice(start, end).matchAll(/\S+/gu)].map((m) => ({ w: m[0], at: start + m.index }));
  while (parts.length && dull(parts[0]!.w)) parts.shift();
  while (parts.length && dull(parts.at(-1)!.w) && !new RegExp(`^${SUFFIX}\\.?$`).test(parts.at(-1)!.w.replace(/,$/, ""))) parts.pop();
  if (!parts.length) return null;
  const last = parts.at(-1)!, e = last.at + last.w.replace(/(?:'s|[.,;:])$/u, "").length; return { start: parts[0]!.at, end: e, words: parts.map((x) => x.w) };
}

/** Names that the text itself gives away. They are then looked for in every part of the payload. */
export function learn(raw: string, keep: ReadonlySet<string>, harmless: readonly RegExp[] = []): Entry[] {
  const text = harmless.reduce((s, re) => s.replace(re, (m) => "\n".repeat(m.length)), raw), t = flat(text), out = new Map<string, Entry>();
  const add = (cls: EntityClass, at: [number, number] | undefined, rank: number, whole = false): void => {
    if (!at) return; const c = whole ? { start: at[0], end: at[1], words: [] } : trim(t, at[0], at[1]); if (!c) return;
    const name = text.slice(c.start, c.end).replace(/[\s.,;:]+$/u, ""), k = squash(name); if (k.length < 2 || keep.has(k) || out.has(k) || (whole && name.split(/\s+/).every(dull))) return;
    out.set(k, entryOf({ name, aliases: [] }, cls, rank));
  };
  for (const m of t.matchAll(ESQ)) add("COUNSEL_INFO", m.indices!.groups!["v"], 3);
  for (const { cls, near, line } of LABELS) { for (const m of t.matchAll(line)) add(cls, m.indices!.groups!["v"], 3, true); for (const m of t.matchAll(near)) add(cls, m.indices!.groups!["v"], 3); }
  for (const m of t.matchAll(TITLED)) add("UNLISTED_NAME", m.indices!.groups!["v"], 1);
  for (const m of t.matchAll(CAPTION)) { add("UNLISTED_NAME", m.indices!.groups!["a"], 1); add("UNLISTED_NAME", m.indices!.groups!["b"], 1); }
  for (const m of t.matchAll(SEQ)) { const c = trim(t, m.index, m.index + m[0].length); if (!c) continue; const firm = /\bL\.?L\.?P\b|\bLaw\b|\bSolicitors\b|\bAdvocates\b/.test(text.slice(c.start, c.end)); add(firm ? "COUNSEL_INFO" : "UNLISTED_NAME", [c.start, c.end], firm ? 2 : 1); }
  return [...out.values()];
}

// ---------- Clauses ----------

const SHINGLE = 6, LEGALESE = /\b(?:shall|hereby|herein|hereof|hereto|hereunder|thereof|therein|notwithstanding|whereas|indemnif\w+|warrants?|covenants?|forthwith|pursuant to|to the (?:fullest|maximum) extent|sole (?:and absolute )?discretion|in the event that)\b/gi;
const wordsOf = (s: string): { w: string; start: number; end: number }[] => [...flat(s).matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
export function clauseIndex(clauses: readonly string[]): { size: number; grams: Map<string, string> }[] {
  return clauses.map((c, i) => { const w = wordsOf(normalize(c)).map((x) => x.w), size = Math.min(SHINGLE, w.length), grams = new Map<string, string>(); for (let k = 0; k + size <= w.length; k++) grams.set(w.slice(k, k + size).join(" "), `clause ${i}`); return { size, grams }; }).filter((c) => c.size > 0);
}
function clauseSpans(text: string, index: ReturnType<typeof clauseIndex>): Span[] {
  const w = wordsOf(text), out: Span[] = [];
  for (const { size, grams } of index) for (let k = 0; k + size <= w.length; k++) if (grams.has(w.slice(k, k + size).map((x) => x.w).join(" "))) out.push({ start: w[k]!.start, end: w[k + size - 1]!.end, cls: "CONFIDENTIAL_CLAUSE", owner: "", rank: 5 });
  // Contract wording nobody listed: a long sentence with two or more words that only contracts use.
  for (const m of text.matchAll(/[^.;\n\uE000]{60,4000}(?:[.;]|(?=\n|$|\uE000))/gu)) { const seen = new Set((m[0].match(LEGALESE) ?? []).map((x) => x.toLowerCase())); if (seen.size >= 2) { const lead = /^[\s"'(]*/.exec(m[0])![0].length; out.push({ start: m.index + lead, end: m.index + m[0].length, cls: "CONFIDENTIAL_CLAUSE", owner: "", rank: 5 }); } }
  return out;
}

// ---------- All together ----------

const DATE = /^(?:(?:19|20)\d{2}[-./ ]\d{1,2}[-./ ]\d{1,2}|\d{1,2}[-./ ]\d{1,2}[-./ ](?:19|20)\d{2})$/;
export interface Rules { entries: readonly Entry[]; clauses: ReturnType<typeof clauseIndex>; keep: ReadonlySet<string> }
/** `solid` leaves out guesses. It is used for field names and for the second look at the result. */
export function detect(text: string, rules: Rules, solid = false): Span[] {
  const t = flat(text), all: Span[] = [], ownerOf = (s: string): string => squash(s) || s;
  for (const e of rules.entries) if (!solid || e.rank >= 3) for (const re of e.res) for (const m of t.matchAll(re)) all.push({ start: m.index, end: m.index + m[0].length, cls: e.cls, owner: e.owner || ownerOf(m[0]), rank: e.rank });
  for (const [cls, rank, re] of PATTERNS) for (const m of t.matchAll(re)) { const [start, end] = m.indices!.groups?.["v"] ?? m.indices![0]!, v = text.slice(start, end); if (DATE.test(v) || rules.keep.has(squash(v))) continue; all.push({ start, end, cls, owner: ownerOf(v), rank }); }
  // After a title even an ordinary word is a name: Mr. Price, Judge May. It is not looked for elsewhere.
  for (const m of t.matchAll(TITLED)) { const [start, stop] = m.indices!.groups!["v"]!, end = stop - (/'s$/i.test(t.slice(start, stop)) ? 2 : 0); if (!rules.keep.has(squash(text.slice(start, end)))) all.push({ start, end, cls: "UNLISTED_NAME", owner: ownerOf(text.slice(start, end)), rank: 1 }); }
  if (!solid) all.push(...clauseSpans(text, rules.clauses));
  // Overlaps become one span, so no part of either is left behind. The surest finding names it.
  const out: Span[] = []; all.sort((a, b) => a.start - b.start || b.end - a.end);
  for (const s of all) {
    const last = out.at(-1); if (!last || s.start >= last.end) { out.push({ ...s }); continue; }
    const top = s.rank > last.rank ? s : last, end = Math.max(last.end, s.end), grown = top.cls !== "CONFIDENTIAL_CLAUSE" && (end !== top.end || last.start !== top.start);
    out[out.length - 1] = { start: last.start, end, cls: top.cls, rank: top.rank, owner: grown && top.rank < 3 ? ownerOf(text.slice(last.start, end)) : top.owner };
  }
  return out.map((s) => s.cls === "CONFIDENTIAL_CLAUSE" ? { ...s, owner: ownerOf(text.slice(s.start, s.end)) } : s.cls === "FINANCIAL_AMOUNT" ? { ...s, owner: text.slice(s.start, s.end).toLowerCase().replace(/\s+/g, " ") } : s);
}
/** Listed names that survive in another spelling, such as AcmeHoldings2026 or a.c.m.e. */
export const termsLeft = (text: string, entries: readonly Entry[]): number => { const f = squash(text); return entries.filter((e) => e.rank >= 4 && e.folded.some((x) => f.includes(x))).length; };

const LOOK: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "@": "a", $: "s", "!": "i" };
const MARK = /(?:attorney|solicitor|lawyer|counsel)client(?:privileg|communic|confiden|material)|(?<!under)privileged(?:and|&)?(?:confidential|communic|material|document|memo|advice)|confidentialandprivileged|(?:legal(?:ly)?|attorney|solicitor|litigation|commoninterest|jointdefen[cs]e|legaladvice|professional)privilege|(?:attorney|counsel|opinion)?workproduct|confidentialsettlement|settlementcommunication|(?:subjectto|protectedby)(?:the)?(?:\w{0,20})privilege|withoutprejudice|(?:fre|rule)408|sealedbycourt|filedunderseal/g;
const HEADER = /^[ \t>*_#=\-[(]{0,40}(?:strictly[ \t]{1,5})?privileged[ \t*_#=\-\])]{0,40}[.:!]?[ \t]{0,40}$/gim;
/** Privilege headers, also when spaced out, split over lines or written with digits. */
export const markers = (text: string): number => { const a = squash(text), b = flat(text).toLowerCase().replace(/[01345@$!]/g, (c) => LOOK[c]!).replace(/[^\p{L}]/gu, ""); return Math.max(a.match(MARK)?.length ?? 0, b.match(MARK)?.length ?? 0) + (flat(text).match(HEADER)?.length ?? 0); };
/** Words that mix Latin with look-alike letters. */
export const mixed = (text: string): number => (text.match(/\p{L}{2,}/gu) ?? []).filter((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u.test(w)).length;
const readable = (b: Buffer): boolean => b.length >= 6 && [...b].every((c) => (c >= 32 && c < 127) || c === 10 || c === 13 || c === 9);
/** file: a document pasted as data. hidden: text that was encoded, so that no pattern can see it. */
export function encoded(text: string): { file: number; hidden: number } {
  let file = (text.match(/%PDF-\d|\bdata:[\w.+-]+\/[\w.+-]+;base64,/gi) ?? []).length, hidden = (text.match(/(?:%[0-9a-f]{2}){3,}|(?:&#x?[0-9a-f]{2,6};){3,}|(?:\\u[0-9a-f]{4}){3,}|(?:\\x[0-9a-f]{2}){3,}/gi) ?? []).length;
  for (const m of text.matchAll(/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{8,}={0,2}/g)) {
    const s = m[0]; if (/^(?:[0-9a-f]{2}){6,}$/i.test(s)) { if (/[a-f]/i.test(s) && readable(Buffer.from(s, "hex"))) hidden++; continue; }
    if (/^(?:JVBERi0|UEsDB|iVBORw0|\/9j\/|0M8R4K)/.test(s)) file++; else if (s.length >= 80 && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) file++;
    else if (/[A-Z]/.test(s.slice(1)) && /[a-z]/.test(s) && readable(Buffer.from(s, "base64")) && /[a-z]{3}/i.test(Buffer.from(s, "base64").toString("latin1")) && (s.endsWith("=") || / /.test(Buffer.from(s, "base64").toString("latin1")))) hidden++;
  }
  return { file, hidden };
}
export const keepRes = (keep: readonly string[]): RegExp[] => keep.map((k) => loose(normalize(k), "gu"));
export const keepSet = (keep: readonly string[]): Set<string> => new Set(keep.map((k) => squash(normalize(k))));
