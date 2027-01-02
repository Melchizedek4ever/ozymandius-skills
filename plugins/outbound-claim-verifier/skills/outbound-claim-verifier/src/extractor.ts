// Text in, atomic claims out. Nothing here decides whether a claim is true.
import type { ClaimClass } from "./schemas.js";

// ---------- One readable text, with the way back to the original ----------

/** `text` has no mark-up, accents or hidden characters. Character i came from original positions at[i] to to[i]. */
export interface View { text: string; at: number[]; to: number[]; problems: Set<"HTML_NOT_PLAIN" | "MIXED_ALPHABETS"> }
const BLOCK = new Set("address article aside blockquote br button dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section select table tbody td tfoot th thead title tr ul".split(" "));
const UNREADABLE = new Set("script style template svg math iframe object embed noscript canvas video audio textarea base meta link".split(" ")), ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "...", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', percnt: "%", dollar: "$", euro: "€", pound: "£", copy: "©", reg: "", trade: "", bull: "\n", middot: " ", times: "x", plus: "+" };
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s(?:[^"'<>]|"[^"]*"|'[^']*'){0,4000})?)\/?>/y, ENT = /&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/iy, ATTR = /\b(?:alt|title|aria-label|placeholder|content|value|href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
/** One code point as plain text. */
function plain(c: string): string {
  if (c < "\x80") return c === "\r" || c === "\0" ? "" : c === "\t" ? " " : c;
  if (/[\u2018\u2019\u201a\u02bc\u2032]/.test(c)) return "'"; if (/[\u201c\u201d\u201e\u00ab\u00bb\u2033]/.test(c)) return '"'; if (/[\u2010-\u2015\u2212\ufe63\uff0d]/.test(c)) return "-";
  if (/[\u2022\u25cf\u25aa\u2023\u2043\u2714\u2705\u2713\u2028\u2029\u0085]/.test(c)) return "\n"; if (/[\u2122\u00ae\u2120]/.test(c)) return ""; if (c === "\u00d7") return "x";
  const d = c.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").replace(/\p{Zs}/gu, " ").replace(/\u2044/g, "/");
  return d.replace(/\p{Nd}/gu, (n) => { let z = n.codePointAt(0)!; if (z < 128) return n; let v = 0; while (v < 9 && /\p{Nd}/u.test(String.fromCodePoint(z - 1))) { z--; v++; } return String(v); });
}
export function viewOf(raw: string): View {
  const out: string[] = [], at: number[] = [], to: number[] = [], problems: View["problems"] = new Set();
  const put = (s: string, a: number, b: number): void => { for (let i = 0; i < s.length; i++) { out.push(s[i]!); at.push(a); to.push(b); } };
  const run = (from: number, end: number, tags: boolean): void => {
    for (let i = from; i < end;) {
      const c = String.fromCodePoint(raw.codePointAt(i)!), n = c.length, prev = raw[i - 1] ?? " ", next = raw[i + 1] ?? " ";
      if (c === "<" && tags && /[a-zA-Z/!?]/.test(next)) {
        TAG.lastIndex = i; const m = TAG.exec(raw);
        if (m) {
          const name = m[2]!.toLowerCase(), stop = i + m[0].length; if (UNREADABLE.has(name)) problems.add("HTML_NOT_PLAIN"); if (BLOCK.has(name)) put("\n", i, stop);
          // Words in attributes are read too: an image text can hold a claim.
          for (const a of m[3]!.matchAll(ATTR)) { const v = a[1] ?? a[2] ?? a[3]!, s = i + 1 + m[1]!.length + m[2]!.length + a.index + a[0].length - v.length - (a[3] === undefined ? 1 : 0); put("\n", s, s); run(s, s + v.length, false); put("\n", s, s); }
          i = stop; continue;
        }
        if (!/^<(?:https?:|mailto:|[^\s<>@]{1,80}@)/i.test(raw.slice(i, i + 90))) problems.add("HTML_NOT_PLAIN");
      }
      if (c === "&") { ENT.lastIndex = i; const m = ENT.exec(raw); if (m) { const e = m[1]!, k = e[0] === "#" ? Number(e[1]!.toLowerCase() === "x" ? `0x${e.slice(2)}` : e.slice(1)) : null, v = k !== null ? (k > 0 && k <= 0x10ffff ? plain(String.fromCodePoint(k)) : null) : ENTITY[e.toLowerCase()] ?? null; if (v === null) problems.add("HTML_NOT_PLAIN"); else put(v, i, i + m[0].length); i += m[0].length; continue; } }
      // Markdown marks inside a figure, as in **40**%, would hide it.
      const mark = c === "*" || c === "`" || (c === "~" && (next === "~" || prev === "~")) || (c === "_" && !(/[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(next))) || (c === "\\" && /[^\w\s]/.test(next));
      if (!mark || (c === "_" && /[[{<%]/.test(prev))) put(plain(c), i, i + n); i += n;
    }
  };
  run(0, raw.length, true); const text = out.join("");
  for (const w of text.match(/\p{L}{2,}/gu) ?? []) if (/\p{Script=Latin}/u.test(w) && /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(w)) problems.add("MIXED_ALPHABETS");
  return { text, at, to, problems };
}

// ---------- Sentences ----------

export interface Sentence { start: number; end: number; text: string }
const SHORT = /(?:\b(?:e\.g|i\.e|vs|etc|Mr|Mrs|Ms|Dr|St|No|Inc|Ltd|Co|Corp|approx|incl|[A-Z])|\b[ap]\.m)\.$/;
export function sentencesOf(text: string): Sentence[] {
  // A line that an email program wrapped goes on in the next one.
  const t = text.split("\n").map((l, i, all) => i + 1 === all.length ? l : l + (/^[a-z%]/.test(all[i + 1]!) || (l.length >= 50 && /^[^\s\-•>#|\d]/.test(all[i + 1]!) && !/[.!?:]$/.test(l.slice(-20).trimEnd())) ? " " : "\n")).join(""), out: Sentence[] = [];
  const add = (a: number, b: number): void => { while (a < b && /[\s>#|•-]/.test(t[a]!) && !(t[a] === "#" && /\d/.test(t[a + 1] ?? "")) && !(t[a] === "-" && /[\d$]/.test(t[a + 1] ?? ""))) a++; while (b > a && /\s/.test(t[b - 1]!)) b--; if (b > a && /[\p{L}\p{N}]/u.test(t.slice(a, b))) out.push({ start: a, end: b, text: t.slice(a, b) }); };
  let from = 0;
  for (const m of t.matchAll(/\n+|[.!?]+["')\]]*(?=\s)|\s\|\s/g)) { const end = m.index + m[0].length; if (m[0][0] === "." && SHORT.test(t.slice(Math.max(0, m.index - 8), m.index + 1)) && !/^\s*\n/.test(t.slice(end))) continue; if (/(?:^|\n)[ ]*\d{1,2}\.$/.test(t.slice(Math.max(0, m.index - 5), m.index + 1))) continue; add(from, end); from = end; }
  add(from, t.length); return out;
}

// ---------- Figures ----------

export interface Found { kind: "figure" | "date" | "term" | "framework"; cls: ClaimClass; /** Equal keys mean the same value and unit. */ key: string; start: number; end: number; /** "More than" and the like. */ strong: boolean; date?: { from: string; to: string } }
const CURRENCY: Record<string, string> = { $: "USD", US$: "USD", C$: "CAD", A$: "AUD", "€": "EUR", "£": "GBP", "¥": "JPY", "₦": "NGN", "₹": "INR", dollar: "USD", euro: "EUR", pound: "GBP" };
const CODE = "USD|EUR|GBP|CAD|AUD|JPY|CHF|NGN|INR|SEK|NOK|DKK|PLN|SGD|HKD|ZAR|AED|USDC|USDT", CUR = `(?:US\\$|C\\$|A\\$|[$€£¥₦₹]|(?:${CODE})(?![A-Za-z]))`, NUM = "\\d+(?:[.,]\\d+)*", SCALE = "(?:[ ]?(?:thousand|million|billion|trillion)\\b|(?:k|mm|m|bn|b|tn)(?![a-z]))";
const PER_UNIT = "(?:users?|seats?|agents?|members?|employees?|locations?|sites?|months?|mo|years?|yr|weeks?|wk|quarters?|days?|hours?|hrs?|invoices?|documents?|docs?|transactions?|projects?|calls?|leads?|contacts?|emails?)";
const PER = `(?:[ ]?(?:(?:/|\\bper\\b|\\ban?\\b|\\beach\\b)[ ]?${PER_UNIT}|,?[ ]?billed (?:monthly|annually|yearly)|monthly|annually|yearly|quarterly|weekly|daily)(?![a-z]))`;
const TIME = "(?:milliseconds?|ms|seconds?|secs?|minutes?|mins?|hours?|hrs?|business days?|working days?|days?|weeks?|months?|years?|yrs?)";
const FIGURE = new RegExp(`(?<![\\p{L}\\d.,])(?:(?<cur>${CUR})[ ]?)?(?<a>${NUM})(?<as>${SCALE})?(?:[ ]?(?:-|to)[ ]?${CUR}?(?<b>${NUM})(?<bs>${SCALE})?)?(?<plus>\\+)?(?:[ -]?(?:(?<pct>%|percent\\b|per cent\\b|percentage points?\\b|pp\\b)|(?<mul>x(?![a-z])|times\\b|fold\\b)|(?<time>${TIME}(?![a-z]))|(?<word>dollars?|euros?|pounds?|${CODE})(?![a-z])))?(?<plus2>\\+|[ ]or more\\b|[ ]and (?:up|counting)\\b)?(?<per>${PER}{1,3})?`, "giu");
const scaled = (raw: string, scale = ""): string | null => {
  if (/,/.test(raw) && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw)) return null; if ((raw.match(/\./g) ?? []).length > 1) return null;
  const s = scale.trim().toLowerCase(), by = s.startsWith("t") && s !== "thousand" ? 12 : s.startsWith("b") ? 9 : s.startsWith("m") ? 6 : s ? 3 : 0, [w, f = ""] = raw.replace(/,/g, "").split(".") as [string, string?];
  const d = f.padEnd(by, "0"); return `${(w + d.slice(0, by)).replace(/^0+(?=\d)/, "")}${d.slice(by).replace(/0+$/, "").replace(/^(?=\d)/, ".")}`;
};
const unitOf = (u: string): string => u.toLowerCase().replace(/^(?:hr|hour)s?$/, "hour").replace(/^(?:mo|month|monthly)s?$/, "month").replace(/^(?:yr|year|yearly|annually)s?$/, "year").replace(/^(?:wk|week|weekly)s?$/, "week").replace(/^(?:min|minute)s?$/, "minute").replace(/^(?:sec|second)s?$/, "second").replace(/^(?:ms|milliseconds?)$/, "ms").replace(/^(?:business|working) days?$/, "workday").replace(/^(?:quarterly)$/, "quarter").replace(/^daily$/, "day").replace(/^docs?$/, "document").replace(/s$/, "");
const perKey = (p = ""): string => [...new Set((p.match(/[a-z]+/gi) ?? []).filter((w) => !/^(?:per|an?|each|billed)$/i.test(w)).map(unitOf))].sort().join("+");
const STRONGER = /(?:\b(?:over|more than|at least|above|upwards? of|exceed(?:s|ed|ing)?|north of|minimum of|no less than|better than|greater than)|>=?)[ ]?(?:an? )?$/i;
const has = (s: string, re: RegExp): boolean => re.test(s);
const GAIN_CUE = /\b(?:sav(?:e[sd]?|ing|ings)|generat\w+|recover\w*|revenue|pipeline|won|earn\w*|return\w*|roi|gain\w*|growth|grew|sales|worth|losing|lose|lost|wast\w+)\b/i;
const SERVICE_CUE = /\b(?:uptime|availab\w+|sla|accura\w+|respon\w+|repl(?:y|ies)|support|set ?up|onboard\w*|go live|live in|implement\w*|deliver\w*|turnaround|latency|deploy\w*|resol\w+|integrat\w+|languages?|countries|within)\b/i;
function classOf(kind: string, near: string): ClaimClass {
  if (kind === "money") return has(near, GAIN_CUE) && !/\bper\b|\//.test(near) ? "METRIC_OR_ROI" : "PRICING_OR_TERMS";
  if (kind === "percent") return /\b(?:off|discount|commission|deposit|upfront|fee|interest)\b/i.test(near) ? "PRICING_OR_TERMS" : has(near, SERVICE_CUE) ? "CAPABILITY_OR_SLA" : "METRIC_OR_ROI";
  if (kind === "time") return /\b(?:trial|contract|notice|refund|money-back|commitment|terms?|net)\b/i.test(near) ? "PRICING_OR_TERMS" : has(near, SERVICE_CUE) ? "CAPABILITY_OR_SLA" : "TEMPORAL_ASSERTION";
  return has(near, SERVICE_CUE) ? "CAPABILITY_OR_SLA" : "METRIC_OR_ROI";
}
const SMALL: Record<string, number> = Object.fromEntries("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ").map((w, i) => [w, i])), TENS: Record<string, number> = Object.fromEntries("twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((w, i) => [w, 20 + i * 10]));
const ONES = [...Object.keys(SMALL), ...Object.keys(TENS)].join("|"), NOUN = "customers?|clients?|companies|teams?|firms?|brands?|businesses|users?|people|countries|cities|offices|projects?|points?|dollars|euros|pounds";
const WORDS = new RegExp(`\\b(?<n>(?:${ONES}|an?|a few|several)(?:[ -](?:and[ ])?(?:${ONES}|hundred|thousand|million|billion))*)(?:[ -](?<u>percent|per cent|x|times|fold|${TIME}|${NOUN}))?\\b`, "gi");
function wordValue(s: string): number | null {
  let total = 0, part = 0, big = false; for (const w of s.toLowerCase().split(/[ -]+/)) { if (w === "and") continue; if (w === "a" || w === "an") part += 1; else if (w in SMALL) part += SMALL[w]!; else if (w in TENS) part += TENS[w]!; else if (w === "hundred") { part *= 100; big = true; } else { const k = { thousand: 1e3, million: 1e6, billion: 1e9 }[w]; if (!k) return null; total += part * k; part = 0; big = true; } }
  return /^an?$/i.test(s) || (!big && /^an? /i.test(s)) ? null : total + part;
}
const MULTIPLE: [RegExp, string][] = [[/\b(?:doubl(?:e[sd]?|ing)(?![ -]?check)|twice(?! (?:a|per|weekly)\b)|twofold)\b/gi, "multiple|2|"], [/\b(?:tripl(?:e[sd]?|ing)|threefold|thrice)\b/gi, "multiple|3|"], [/\b(?:quadrupl(?:e[sd]?|ing)|fourfold)\b/gi, "multiple|4|"], [/\b(?:tenfold)\b/gi, "multiple|10|"], [/\b(?:halv(?:e[sd]?|ing)|in half|half (?:the|of|as|your|their))\b/gi, "percent|50|"]];
const FRACTION = /\b(?:(?<p>one|two|three|four|five|six|seven|eight|nine|\d{1,3})[ ](?:in|out of)(?: every)?[ ](?<q>two|three|four|five|six|seven|eight|nine|ten|\d{1,4})|(?<n>an?|one|two|three|four)[ -](?<d>third|quarter|fifth|tenth)s?(?= (?:of|less|fewer|more|lower|higher|faster)))\b/gi, PARTS: Record<string, number> = { third: 3, quarter: 4, fifth: 5, tenth: 10 };
const VAGUE = /\b(?:dozens|scores|hundreds|(?:tens of |hundreds of )?thousands|millions|billions|countless|numerous|an order of magnitude|most (?:of our )?(?:customers|clients|teams|companies|firms))\b/gi;

// ---------- Dates ----------

const MON = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?", MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const DATES = new RegExp(`\\b(?:(?<iso>\\d{4}-\\d{2}-\\d{2})|(?<sl>\\d{1,2}[/.]\\d{1,2}[/.](?:\\d{4}|\\d{2}))|(?<d1>\\d{1,2})(?:st|nd|rd|th)?(?: of)?[ ](?<m1>${MON})\\.?(?:,?[ ](?<y1>\\d{4}))?|(?<m2>${MON})\\.?[ ](?<d2>\\d{1,2})(?:st|nd|rd|th)?(?![\\d])(?:,?[ ](?<y2>\\d{4}))?|(?<m3>${MON})\\.?,?[ ](?<y3>\\d{4})|(?<q>[QH][1-4])[ ']{0,2}(?<y4>\\d{4})|(?<y5>(?:19|20)\\d{2}))\\b(?![%\\d])`, "gi"), pad = (n: number | string): string => String(n).padStart(2, "0"), last = (y: number, m: number): string => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
function dateOf(g: Record<string, string | undefined>): { key: string; range?: { from: string; to: string } } {
  const mon = (m: string): number => MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1, one = (d: string): { key: string; range: { from: string; to: string } } => ({ key: d, range: { from: d, to: d } });
  if (g["iso"]) return one(g["iso"]); if (g["sl"]) return { key: `as written ${g["sl"]}` };
  const m = g["m1"] ?? g["m2"], d = g["d1"] ?? g["d2"], y = g["y1"] ?? g["y2"]; if (m && d) return y ? one(`${y}-${pad(mon(m))}-${pad(d)}`) : { key: `${pad(mon(m))}-${pad(d)}` };
  if (g["m3"]) { const n = mon(g["m3"]), Y = Number(g["y3"]); return { key: `${Y}-${pad(n)}`, range: { from: `${Y}-${pad(n)}-01`, to: last(Y, n) } }; }
  if (g["q"]) { const Y = Number(g["y4"]), n = Number(g["q"][1]), size = g["q"][0]!.toUpperCase() === "Q" ? 3 : 6, end = Math.min(12, n * size); return { key: `${Y}-${g["q"].toUpperCase()}`, range: { from: `${Y}-${pad(end - size + 1)}-01`, to: last(Y, end) } }; }
  return { key: g["y5"]!, range: { from: `${g["y5"]}-01-01`, to: `${g["y5"]}-12-31` } };
}

// ---------- Words that claim something without a figure ----------

const TERMS: [ClaimClass, string, RegExp][] = [
  ["PRICING_OR_TERMS", "free", /\b(?:for free|free of charge|free (?:trial|plan|tier|audit|setup|set-up|onboarding|pilot|forever|access|consultation|month|account|version|migration|shipping|assessment)|(?:is|are|it's|completely|totally|100%) free(?! (?:to|on|at|for (?:a|an|the)|this|next|tomorrow|today)\b)|at no (?:extra |additional )?(?:cost|charge)|no cost)\b/gi], ["PRICING_OR_TERMS", "no contract", /\b(?:no (?:long-term |annual )?(?:contracts?|commitments?|lock-ins?|strings attached|obligations?)|month-to-month)\b/gi], ["PRICING_OR_TERMS", "cancel", /\b(?:cancel (?:any ?time|whenever)|no cancellation fees?)\b/gi],
  ["PRICING_OR_TERMS", "money back", /\b(?:money[- ]back(?: guarantee)?|full refund|refundable|or you don't pay|pay nothing|pay only (?:if|when))\b/gi], ["PRICING_OR_TERMS", "no fees", /\bno (?:hidden |setup |set-up |extra |additional |upfront |monthly )*(?:fees?|costs?|charges?)\b/gi], ["PRICING_OR_TERMS", "discount", /\b(?:discount(?:s|ed)?|special (?:price|rate|offer)|best price|lowest price|cheapest|price match|price lock|locked-in price|flat (?:fee|rate)|unlimited|forever|for life|lifetime|for (?:your|the) (?:whole|entire) \w+)\b/gi],
  ["TEMPORAL_ASSERTION", "urgency", /\b(?:limited[- ]time|last chance|expires? (?:soon|today|tonight|tomorrow)|(?:offer|price|discount|deal|promo\w*|sale|enrol\w*|registration)s? (?:ends?|expires?|closes?|runs out)|only (?:a few|\w+) (?:spots?|seats?|slots?|places?|units?)(?: \w+)? (?:left|remaining|available)|(?:spots?|seats?|slots?) (?:left|remaining|are filling)|while (?:supplies|stocks?) last|act now|prices? (?:go|goes|going|will go) up|today only|this week only|ends (?:today|tonight|tomorrow|soon|this \w+|next \w+|mon|tues|wednes|thurs|fri|satur|sun)\w*)\b/gi],
  ["CAPABILITY_OR_SLA", "always on", /\b(?:24\/7(?:\/365)?|24x7|around the clock|round-the-clock|real[- ]time|instant(?:ly)?|same[- ]day|next[- ]day|zero downtime|no downtime)\b/gi],
  ["CAPABILITY_OR_SLA", "superlative", /(?<![\p{L}\d])(?:#1|number one|no\. ?1|world[- ]class|best[- ]in[- ]class|industry[- ]leading|market[- ]leading|award[- ]winning|(?:the|world's|industry's|market's|our) (?:\w+ )?(?:best|leading|fastest|largest|biggest|most \p{L}+|safest|easiest|simplest|smartest|strongest|cheapest|highest|lowest|only|first|top)|(?:nobody|no one|no other \p{L}+) (?:else )?\p{L}+|unlike (?:any|other|every)|unmatched|unrivall?ed|unparalleled|second to none|state[- ]of[- ]the[- ]art|cutting[- ]edge|revolutionary|game[- ]chang\w+|next[- ]gen\w*|proven|(?:faster|cheaper|better|safer|more \p{L}+) than (?:any|every|all|the competition|competitors?|anyone|other))(?![\p{L}])/giu],
  ["COMPLIANCE_OR_LEGAL", "legal status", /\b(?:fully |certified |legally |officially )*(?:compliant|certified|accredited|audited|attested|licen[cs]ed|patented|patent[- ]pending|insured|bonded|authori[sz]ed (?:by|reseller|partner)|approved by|regulated by|endorsed by|legally (?:binding|valid|required|sound)|court[- ]admissible|regulator[- ]approved|bank[- ]grade|military[- ]grade|enterprise[- ]grade)(?=\W|$)/gi],
  ["COMPLIANCE_OR_LEGAL", "encryption", /\b(?:end-to-end encrypt\w+|encrypt(?:ed|ion|s)\b|AES[- ]?\d+|zero[- ]knowledge|data never leaves|pen(?:etration)?[- ]test\w*)/gi],
];
const FRAMEWORK = /\b(?:SOC[ -]?[123](?:[ -]?Type[ -]?(?:II|I|2|1)\b)?|ISO(?:\/IEC)?[ -]?\d{4,5}(?:[-:]\d{1,4})*|HIPAA|HITECH|HITRUST|GDPR|UK GDPR|CCPA|CPRA|PCI(?:[ -]?DSS)?(?:[ ]?Level[ ]?\d)?|Fed ?RAMP(?:[ ](?:High|Moderate|Low))?|FISMA|NIST(?:[ ][A-Z]*[ ]?[\d-]+)?|CMMC(?:[ ]Level[ ]?\d)?|FERPA|COPPA|GLBA|SOX|Sarbanes-Oxley|FINRA|FDA|FTC|SEC|CE[ -]mark\w*|WCAG(?:[ ]?[\d.]+)?(?:[ ]AA?A?)?|Section 508|EU AI Act|AI Act|DORA|NIS ?2|eIDAS|CAN-SPAM|TCPA|KYC|AML|Cyber Essentials(?: Plus)?|B Corp|TISAX|CSA STAR|21 CFR(?: Part \d+)?|MiCA|PSD2)\b/g;
/** The same names in lower case, where they mean nothing else. */
const FRAMEWORK_LOW = /\b(?:soc[ -]?[123](?:[ -]?type[ -]?(?:ii|i|2|1)\b)?|iso(?:\/iec)?[ -]?\d{4,5}|hipaa|hitrust|gdpr|ccpa|pci[ -]?dss|fedramp|finra|cmmc)\b/gi;
export const frameworkKey = (s: string): string => s.toLowerCase().replace(/\/iec/, "").replace(/type[ -]?ii\b/, "type 2").replace(/type[ -]?i\b/, "type 1").replace(/[^a-z0-9]/g, "");
export const STATUS = /\b(certif|accredit|complian|complies|audit|attest|approv|regist|licen[cs]|align|ready)\w*/gi;

/** Phrases that no evidence can carry. They stay forbidden even if the registry holds them. */
export const ABSOLUTE = /\b(?:(?:zero|0(?:[ ]?%)?|no|without(?: any)?|nil)[ -]+(?:legal |compliance |security |financial |business |audit |real |any )*risks?\b(?! (?:assessment|register|team|score|report))|risk[ -]?free|(?:eliminat\w+|remov\w+|take away) (?:all|any|every|the|your) (?:\w+ )?(?:risks?|liabilit\w+|errors?)|guarante\w+ (?:\w+ ){0,3}(?:complian\w+|results?|roi|returns?|success|savings?|growth|revenue|leads?|rankings?|approval|security|profits?|sales|meetings?|outcomes?|wins?|increase|reduction)|(?:complian\w+|results?|roi|returns?|success|savings?|growth|approval|security) (?:is |are )?guaranteed|(?:100|a hundred|one hundred)[ ]?(?:%|percent|per cent)[ -]?(?:secure|safe|compliant|accurate|accuracy|guaranteed?|success|satisfaction|effective|reliable|uptime|error[- ]free|legal|risk[- ]free|protected|complian\w+|unhackable)|(?:fully|completely|totally|perfectly|absolutely|always|permanently) (?:compliant|secure|safe|accurate|protected|legal)|never (?:fails?|goes down|miss(?:es)?|breaks?|been (?:hacked|breached))|(?:always|never) works?|cannot (?:fail|be (?:hacked|breached|beaten))|can't (?:fail|lose|go wrong|be (?:hacked|breached|beaten))|bullet[ -]?proof|fool[ -]?proof|fail[ -]?proof|hack[ -]?proof|audit[ -]?proof|future[ -]?proof|lawsuit[ -]?proof|unhackable|unbreakable|impenetrable|error[ -]?free|flawless(?:ly)?|(?:will|you'll) (?:always )?pass (?:any|every|your|the) (?:\w+ )?(?:audit|inspection|assessment)s?|(?:makes?|keeps?|gets?) (?:you|your \w+) (?:fully |instantly |automatically )?complian\w+|instant(?:ly)? complian\w+|(?:total|complete|absolute|full) (?:protection|security|immunity|certainty|peace of mind)|no (?:downside|catch|way to lose)|sure[ -]?fire|legal(?:ly)? (?:immune|immunity)|(?:can't|cannot|won't|never|will not) (?:be|get) (?:sued|fined|penali[sz]ed)|(?:double|triple|10x) your (?:money|investment)|we guarantee|guaranteed(?! (?:by|to be reviewed))|guarantees? (?:that|you|your|to)\b)/gi;
const HIDDEN = ["zerorisk", "riskfree", "guaranteedcompliance", "guaranteedresults", "guaranteedroi", "fullycompliant", "bulletproof", "unhackable", "neverfails"];
export function absolutes(text: string): { start: number; end: number }[] {
  const out = [...text.matchAll(ABSOLUTE)].filter((m) => !/^guaranteed?$/i.test(m[0]) || !/money[- ]back[ ]$/i.test(text.slice(0, m.index))).map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const at: number[] = []; let s = ""; for (let i = 0; i < text.length; i++) if (/[a-z0-9@$]/i.test(text[i]!)) { s += ({ "0": "o", "1": "i", "3": "e", "@": "a", $: "s" } as Record<string, string>)[text[i]!] ?? text[i]!.toLowerCase(); at.push(i); }
  for (const h of HIDDEN) for (let k = s.indexOf(h); k >= 0; k = s.indexOf(h, k + 1)) { const a = at[k]!, b = at[k + h.length - 1]! + 1; if (/[a-z0-9]/i.test(text[a - 1] ?? " ") || /[a-z0-9]/i.test(text[b] ?? " ") || out.some((o) => o.start < b && a < o.end)) continue; out.push({ start: a, end: b }); }
  return out.sort((a, b) => a.start - b.start);
}

// ---------- All figures, dates and terms of one sentence ----------

export const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|(?<![^\s@<>"'(),;:[\]])[^\s@<>"'(),;:[\]]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
/** Numbers that assert nothing: list numbers, the length of a call, B2B, 1:1. */
const IDLE = /^\d{1,2}[.)](?=\s)|\b(?:\d{1,2}|ten|fifteen|twenty|thirty|five)(?:-\d{1,2})?[ -]?(?:min(?:ute)?s?)[ -]?(?:\w+[ ])?(?:call|chat|demo|meeting|conversation|walk-?through|intro|slot)\b|\b(?:call|chat|demo|meeting|talk|speak|spare|give me|grab)[ ](?:for[ ]|of[ ])?(?:\d{1,2}|ten|fifteen|twenty|thirty|five)[ -]?min(?:ute)?s?\b|\b\d{1,2}(?::\d{2})?[ ]?[ap]\.?m\b\.?|\b\d{1,2}:\d{2}\b|\b(?:B2B|B2C|D2C|P2P|1:1|1-on-1|one-on-one)\b|(?:©|\(c\)|\bcopyright)[ ]?\d{4}(?:-\d{4})?/gi;
const blank = (t: string, re: RegExp): string => t.replace(re, (m) => "\u0001".repeat(m.length));
export function findAll(raw: string): Found[] {
  let t = blank(blank(raw, LINK), IDLE); const out: Found[] = [], take = (a: number, b: number): void => { t = t.slice(0, a) + "\u0001".repeat(b - a) + t.slice(b); };
  for (const re of [FRAMEWORK, FRAMEWORK_LOW]) for (const m of [...t.matchAll(re)]) { out.push({ kind: "framework", cls: "COMPLIANCE_OR_LEGAL", key: frameworkKey(m[0]), start: m.index, end: m.index + m[0].length, strong: false }); take(m.index, m.index + m[0].length); }
  for (const [cls, name, re] of TERMS) for (const m of [...t.matchAll(re)]) { if (!m[0].trim()) continue; out.push({ kind: "term", cls, key: `${name}|${m[0].toLowerCase().replace(/[^a-z0-9#]+/g, " ").trim()}`, start: m.index, end: m.index + m[0].length, strong: false }); if (/\d/.test(m[0])) take(m.index, m.index + m[0].length); }
  for (const m of [...t.matchAll(DATES)]) { if (m.groups!["y5"] && new RegExp(`^[ ]?(?:${NOUN}|${TIME}|invoices|hours)\\b|^[,.]\\d`, "i").test(t.slice(m.index + 4))) continue; if (m.groups!["y5"] && /[$€£][ ]?$/.test(t.slice(0, m.index))) continue; const d = dateOf(m.groups!); out.push({ kind: "date", cls: "TEMPORAL_ASSERTION", key: `date|${d.key}`, start: m.index, end: m.index + m[0].length, strong: false, ...(d.range ? { date: d.range } : {}) }); take(m.index, m.index + m[0].length); }
  const near = (a: number, b: number): string => raw.slice(Math.max(0, a - 45), b + 35);
  const figure = (kind: string, value: string, unit: string, a: number, b: number, plus: boolean): void => { out.push({ kind: "figure", cls: classOf(kind, near(a, b)), key: `${kind}|${value}|${unit}`, start: a, end: b, strong: plus || STRONGER.test(raw.slice(Math.max(0, a - 24), a)) }); };
  for (const m of [...t.matchAll(FRACTION)]) { const g = m.groups!, v = (w: string): number => SMALL[w.toLowerCase()] ?? (/^an?$/i.test(w) ? 1 : Number(w)); figure("fraction", `${v(g["p"] ?? g["n"]!)}/${g["q"] ? v(g["q"]) : PARTS[g["d"]!.toLowerCase()]}`, "", m.index, m.index + m[0].length, false); take(m.index, m.index + m[0].length); }
  for (const m of [...t.matchAll(FIGURE)]) {
    const g = m.groups!, a = m.index, b = a + m[0].length, hi = g["b"], second = g["bs"] ?? "", v1 = scaled(g["a"]!, g["as"] ?? (hi ? second : "")), v2 = hi ? scaled(hi, second) : null, value = v1 === null || (hi && v2 === null) ? `unreadable ${m[0]}` : hi ? `${v1}-${v2}` : v1;
    const cur = g["cur"] ?? g["word"], kind = cur ? "money" : g["pct"] ? "percent" : g["mul"] ? "multiple" : g["time"] ? "time" : "count";
    const unit = cur ? [CURRENCY[cur.toUpperCase()] ?? CURRENCY[cur.toLowerCase().replace(/s$/, "")] ?? cur.toUpperCase(), perKey(g["per"])].filter(Boolean).join(" ") : kind === "time" ? [unitOf(g["time"]!), perKey(g["per"])].filter(Boolean).join(" ") : /point|pp/i.test(g["pct"] ?? "") ? "points" : perKey(g["per"]);
    figure(kind, value, unit, a, b, Boolean(g["plus"] ?? g["plus2"])); take(a, b);
  }
  for (const [re, key] of MULTIPLE) for (const m of [...t.matchAll(re)]) { const [k, v] = key.split("|") as [string, string]; figure(k, v, "", m.index, m.index + m[0].length, false); take(m.index, m.index + m[0].length); }
  for (const m of [...t.matchAll(VAGUE)]) { figure("vague", m[0].toLowerCase(), "", m.index, m.index + m[0].length, false); take(m.index, m.index + m[0].length); }
  for (const m of [...t.matchAll(WORDS)]) {
    const u = m.groups!["u"]?.toLowerCase(), v = wordValue(m.groups!["n"]!); if (v === null || (!u && v < 100) || (v === 1 && u !== "percent")) continue;
    const kind = !u ? "count" : /^per/.test(u) ? "percent" : /^(?:x|times|fold)$/.test(u) ? "multiple" : /^(?:dollar|euro|pound)/.test(u) ? "money" : new RegExp(`^${TIME}$`).test(u) ? "time" : "count"; figure(kind, String(v), kind === "money" ? CURRENCY[u!.replace(/s$/, "")]! : kind === "time" ? unitOf(u!) : "", m.index, m.index + m[0].length, false);
  }
  return out.sort((a, b) => a.start - b.start);
}

// ---------- Words ----------

const list = (s: string): ReadonlySet<string> => new Set(s.trim().split(/\s+/));
export const stem = (w: string): string => { const l = w.toLowerCase().replace(/'s?$|'(?=s$)/, ""), s = l.replace(/(?:ations?|ings?|ed|es|s|ly|ers?)$/, ""), r = (s.length >= 3 ? s : l).replace(/e$/, ""); return r.length > 3 && r.at(-1) === r.at(-2) ? r.slice(0, -1) : r; };
/** Words that add no claim of their own. Direction words are here because direction is checked on its own. */
const NEUTRAL_WORDS = list(`a an the and or but nor of in on at to for by with from as into onto over under up out off than then so if when while where how why what which who whose that this these those there here it its it's is are was were be been being am do does did has have had having can could may might must shall should will would i i'm i'd i've i'll me my we we're we've we'd we'll us our ours you you're you've you'd you'll your yours he she they they're their them his her one two three more most less least few many much some any each every all both other another same such own very just only also too even still yet already again ever once not no yes don't doesn't didn't won't isn't aren't
about after before during between across through within without per via because since until around against along among like unlike instead rather
cut cuts cutting reduce reduced lower lowered decrease decreased drop dropped fewer save saved saving grow grew growing increase increased raise raised boost boosted higher improve improved lift lifted gain gained shrink
help helps helped helping let lets make makes made making get gets got give gives given take takes took taken go goes went come came keep keeps kept put puts set use uses used using work works worked working need needs want wants look looks looking see sees saw seen show shows showed know knows find finds found think thought try tried start started starting run runs running say says said tell told ask asked talk talked speak share shared send sent read write bring brings offer offers offered provide provides provided include includes including included hold holds
hi hello hey dear thanks thank regards best cheers sincerely please sorry welcome hope wishes team teams company companies client clients customer customers business businesses people person folks user users firm firms today tomorrow yesterday week weeks month months year years day days hour hours minute minutes time times now soon later next last first new current currently recent recently quick quickly short brief simple simply easy easily good great better well able available open interested interest worth
call calls chat demo meeting meet book reply replies answer question questions email emails message note details detail info information example examples case study proof story result results figure figures number numbers way ways thing things lot bit part side end point idea reason kind type sort level page site link click learn below above attached unsubscribe stop opt subject re fwd plan plans price prices pricing cost costs
down percent average total almost nearly approximately roughly exactly per starting`);
const NEUTRAL = new Set([...NEUTRAL_WORDS].map(stem));
export const isNeutral = (w: string): boolean => NEUTRAL_WORDS.has(w.toLowerCase()) || NEUTRAL.has(stem(w));
export const wordsOf = (s: string): { w: string; start: number; end: number }[] => [...s.matchAll(/[\p{L}\p{N}]+(?:['.&][\p{L}\p{N}]+)*/gu)].map((m) => ({ w: m[0], start: m.index, end: m.index + m[0].length }));
/** Content words, as stems. */
export const contentOf = (s: string): string[] => wordsOf(s.replace(LINK, " ")).map((x) => x.w).filter((w) => w.length > 2 && !/\d/.test(w) && !isNeutral(w)).map(stem);

// ---------- Names and proof ----------

const CAPS = list(`Trusted Used Loved Chosen Relied Backed Featured Case Study I I'm I'd I've I'll January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday Mon Tue Wed Thu Fri Sat Sun CRM ERP API APIs AI ROI KPI KPIs SLA SLAs PDF CSV SaaS B2B B2C CEO CFO COO CTO CMO VP HR IT PR PO POs SEO SMS URL US USA UK EU EMEA APAC UTC GMT EST PST CET AM PM FAQ Q&A OK P.S PS RE FW English Series English-speaking STOP UNSUBSCRIBE Internet Monday's GAAP IFRS AP AR USD EUR GBP Black Cyber`);
export const PRAISE = /^\s*(?:'s\b|(?:has|have|had|was|were|is|are|just|recently|also|now|and|team)?\s*(?:cut|cuts|sav|saw|sees|grew|grow|reduc|lov|us(?:es|ed)\b|cho(?:se|ose)|switch|trust|reli|increas|doubl|tripl|halv|boost|improv|went|moved|signed|renew|recommend|rat(?:es|ed)|call|replac|win|won|gain|drop|clos|process|automat|achiev|earn|generat|hit|work|ran|runs|got|made|did|stopp|eliminat|recover|scal|migrat|report|found|love|partner|hired|paid|pays|bought))/i;
export const PROOF_CUE = /\b(?:trusted by|used by|loved by|chosen by|relied on by|backed by|(?<!\b(?:your|their|his|her|its|my)[ ])\bclients? (?:like|such as|include|including|love|see|tell)|(?<!\b(?:your|their|his|her|its|my)[ ])\bcustomers? (?:like|such as|include|including|love|see|tell|say)|(?:companies|firms|teams|brands|businesses|agencies|others|people) (?:like (?!yours?\b)|such as|including)|(?:we|we've|we have) (?:\w+ )?(?:helped|worked with|served|partnered with|supported|delivered for)|our (?:\w+ )?(?:clients?|customers?|users?) (?:\w+ )?(?:\w+)|(?<!\b(?:your|their|his|her|its|my)[ ])\b(?:clients|customers)[ ](?:\w+[ ]){0,2}(?:see|sees|seeing|saw|sav\w+|get|getting|got|cut|cutting|love|report|say|switch\w*|win|winning|grow\w*|trust|rely|choose|chose|prefer|renew|stay)\b|case study|testimonials?|success stor\w+|(?:fortune|ftse|inc\.?) ?\d+|(?:five|5)[- ]star|rated|as seen (?:in|on)|featured (?:in|on))\b/i;
/** Names nobody listed. `known` says which words are harmless. */
export function unknownNames(s: string, known: (w: string) => boolean): { start: number; end: number }[] {
  const t = s.replace(LINK, (m) => "\u0001".repeat(m.length)), all = wordsOf(t), long = all.filter((x) => /\p{L}{4}/u.test(x.w)), heading = long.length >= 2 && long.filter((x) => /^\p{Lu}/u.test(x.w)).length / long.length >= 0.7 && !/[.!?]$/.test(s), proof = PROOF_CUE.test(s);
  const harmless = (w: string): boolean => CAPS.has(w) || CAPS.has(w.replace(/'s$/, "")) || known(w) || isNeutral(w), out: { start: number; end: number }[] = [];
  const list = /\b(?:trusted by|used by|loved by|chosen by|(?:clients?|customers?|companies|firms|teams|brands|businesses|agencies) (?:like|such as|including|include)|(?:worked|partnered) with)\s/i.exec(t); let tail = list ? list.index + list[0].length : Infinity; if (list && /^(?:yours?|you)\b/i.test(t.slice(tail))) tail = Infinity;
  all.forEach((x, i) => {
    const first = i === 0 || /[:"(•]\s*$|[.!?]\s+$/.test(t.slice(Math.max(0, x.start - 4), x.start)), cap = /^\p{Lu}/u.test(x.w) || /^\p{Ll}+\p{Lu}/u.test(x.w); let hit = false;
    if (harmless(x.w) || /^\d/.test(x.w)) hit = false; else if (x.start >= tail && i < all.length) hit = cap || all.slice(0, i).filter((y) => y.start >= tail).length < 6;
    else if (!cap) hit = false; else if (heading) hit = proof || PRAISE.test(t.slice(x.end)); else if (!first) hit = true; else hit = /'s$/.test(x.w) || PRAISE.test(t.slice(x.end)) || (/^\p{Lu}/u.test(all[i + 1]?.w ?? "") && !harmless(all[i + 1]!.w) && /^[ ]?$/.test(t.slice(x.end, all[i + 1]!.start)));
    if (!hit) return; const end = x.end - (/'s$/.test(x.w) ? 2 : 0), prev = out.at(-1); if (prev && /^[ ]?(?:(?:&|of)[ ])?$/.test(t.slice(prev.end, x.start))) prev.end = end; else out.push({ start: x.start, end });
  }); return out;
}
/** Quoted praise of four words or more. */
export const quotes = (s: string): { start: number; end: number }[] => [...s.matchAll(/"([^"]{8,1500})"/g)].filter((m) => wordsOf(m[1]!).length >= 4).map((m) => ({ start: m.index + 1, end: m.index + m[0].length - 1 }));

const PROMISE = /\byou(?:'ll| will| can| get| receive| gain| have access)\b/i, PERSON = /\b(?:you|your|yours|you're|you've|i|i'm|i've|i'd|i'll|me|my|he|she|they|his|her|their)\b/i;
const JOB = /\b(?:head|vp|director|manager|founder|co-founder|ceo|cto|coo|cfo|president|partner|lead|executive|associate|representative|account|sales|marketing)\b/i;
const US_CUE = /\b(?:we|we're|we've|we'll|we'd|our|ours)\b/i, TALK = /\b(?:would love|we'd love|would like|we'd like|looking forward|happy to|glad to|let me know|reach (?:me|us|out)|reply|get in touch|hope|no worries|happy|thanks|thank you|congrat\w+|welcome|nice to|great to (?:meet|see|hear|talk|speak)|good to|can we|could we|shall we|should we|we (?:spoke|met|talked|chatted|connected|noticed|saw|read|heard)|our (?:call|chat|conversation|meeting|last))\b/i;
const START = /^(?:automat|eliminat|reduc|cut|sav|boost|increas|doubl|stop|replac|integrat|connect|encrypt|detect|prevent|protect|secur|clos|speed|slash|grow|win|improv|accelerat|streamlin)/i;
/** Does this sentence say what the sender, or the product, can do? */
export function speaksOfUs(s: string, channel: string, part: string, ours: RegExp | null): boolean {
  if (TALK.test(s) || (/\?$/.test(s) && !US_CUE.test(s) && !ours?.test(s))) return false; const n = wordsOf(s).length, line = !/[.!?:,]$/.test(s); if (n < 2 || (line && n <= 8 && JOB.test(s) && !US_CUE.test(s))) return false;
  if (part === "body" && !PERSON.test(s)) return true; if (/\?$/.test(s)) return US_CUE.test(s) || Boolean(ours?.test(s)); if (PROMISE.test(s) && !/\b(?:if|when|whether|how|where|what) you\b/i.test(s)) return true;
  return US_CUE.test(s) || Boolean(ours?.test(s)) || START.test(s) || (channel === "landing_page" && part === "body") || /\b(?:the|this) (?:platform|software|tool|product|service|solution|app|system)\b/i.test(s);
}

// ---------- Language ----------

const ENGLISH = list("the a an and of to in for is are with your our we you it on that this from by at as be can will have has not or if how what i my do get more no all when out up per"), FOREIGN = list("der die das und nicht wir sie ist ein eine fur mit auf ihre ihr el la los las que para con por una uno su nuestro le les des pour nous vous est une votre avec dans il che per non della sono het een van voor niet och att det som uma voce nao seu com os");
/** The patterns are English. A text in another language would come out as clean, so it is refused. */
export function otherLanguage(text: string, sentences: readonly Sentence[]): boolean {
  const letters = text.match(/\p{L}/gu) ?? []; if (letters.filter((c) => !/\p{Script=Latin}/u.test(c)).length > Math.max(3, letters.length * 0.02)) return true;
  const check = (s: string, min: number): boolean => { const w = wordsOf(s).map((x) => x.w.toLowerCase()); if (w.length < min) return false; const en = w.filter((x) => ENGLISH.has(x)).length, fo = w.filter((x) => FOREIGN.has(x)).length; return fo >= 2 && fo > en; };
  const w = wordsOf(text).map((x) => x.w.toLowerCase()); return check(text, 4) || sentences.some((s) => check(s.text, 4)) || (w.length >= 30 && w.filter((x) => ENGLISH.has(x)).length / w.length < 0.08);
}
