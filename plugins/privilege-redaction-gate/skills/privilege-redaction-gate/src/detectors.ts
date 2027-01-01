// Deterministic detectors. Text in, spans out. Nothing here prints, stores or sends anything.
import { createHash } from 'node:crypto';
import { COMMON, FIRST, STATES, STREETS } from './lexicon.js';
import type { EntityType, Mode, Rules } from './schemas.js';
import { canonical, type Known } from './vault.js';

export interface Span { start: number; end: number; type: EntityType; conf: number; owner?: string }
export interface Extra { text: string; type: EntityType; confidence: number }
export interface Detection { spans: Span[]; candidates: string[]; emptyLabels: string[] }

/** Undo tricks that hide digits from a pattern: zero-width characters, odd spaces, full-width and non-Latin digits. */
export function normalize(raw: string): { text: string; removed: number } {
  let removed = 0;
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu, () => { removed++; return ''; })
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ').replace(/[\u2028\u2029\u0085]/g, '\n').replace(/([ \t\n])\1{400,}/g, m => m.slice(0, 400))
    .replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\p{Nd}/gu, c => { let z = c.codePointAt(0)!; if (z < 128) return c; let d = 0; while (d < 9 && /\p{Nd}/u.test(String.fromCodePoint(z - 1))) { z--; d++; } return String(d); });
  return { text, removed };
}

const DASH = '[-\u2010-\u2015\u2212]';
/** Case-insensitive source, as a group. The rest of a pattern stays case-sensitive, which the name rules depend on. */
const ci = (s: string): string => '(?:' + s.replace(/\\.|\[[^\]]*\]|[a-z]/g, t => t.length === 1 ? `[${t.toUpperCase()}${t}]` : t.replace('a-z', 'a-zA-Z')) + ')';
const NO = ci('(?:numbers?|nos?\\.?|num\\.?|#|id)');
const GAP = `[ \\t]*(?:(?:${NO}|${ci('is|was|of')}|[:=#()]|${DASH})[ \\t]*){0,4}\\n?[ \\t]*`;
const CODE = '(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9]))';
const DATE = `(?:\\d{1,4}[/.\\-]\\d{1,2}[/.\\-]\\d{1,4}|${ci('(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*')}\\.?[ ]\\d{1,2}(?:st|nd|rd|th)?,?[ ]\\d{4}|\\d{1,2}(?:st|nd|rd|th)?[ ](?:of[ ])?[A-Z][a-z]{2,8}\\.?,?[ ]\\d{4})`;
const B58 = '[1-9A-HJ-NP-Za-km-z]';

const sha = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();
function base58check(s: string): boolean {
  let n = 0n; for (const c of s) n = n * 58n + BigInt('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c));
  const b = Buffer.from(n.toString(16).padStart(50, '0'), 'hex');
  return b.length === 25 && sha(sha(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21));
}
const digits = (s: string): string => s.replace(/\D/g, '');
function luhn(s: string): boolean {
  let t = 0; [...digits(s)].reverse().forEach((c, i) => { let d = +c; if (i % 2 && (d *= 2) > 9) d -= 9; t += d; }); return t % 10 === 0;
}
function mod97(s: string): boolean {
  const v = s.replace(/\s/g, ''); let r = 0;
  for (const c of v.slice(4) + v.slice(0, 4)) for (const d of String(parseInt(c, 36))) r = (r * 10 + +d) % 97;
  return r === 1;
}

type Score = (value: string) => number; // 0 means "not one of these"
interface Rule { type: EntityType; re: RegExp; conf: number | Score }
const rule = (type: EntityType, src: string, conf: number | Score = 0.95, flags = ''): Rule => ({ type, re: new RegExp(src, 'gdu' + flags), conf });
/** A label followed by its value. Only the value is taken out, so the AI still sees what the field was. */
const labelled = (type: EntityType, label: string, value: string, conf: number | Score = 0.97): Rule =>
  rule(type, `(?<![\\p{L}\\p{N}])${ci(label)}(?![a-z])${GAP}(?<v>${value})`, conf);

const DOCKET = '\\d{1,2}:\\d{2}-?[A-Za-z]{2,4}-?\\d{2,6}(?:-[A-Za-z]{1,4})*(?:-\\d{1,3})?(?:[ ]?\\([A-Z]{2,4}\\))*';
const CASE_ID = `(?:${DOCKET}|(?=[A-Za-z0-9:./-]*\\d)[A-Za-z0-9](?:[A-Za-z0-9]|[:./-](?=[A-Za-z0-9]))+)`;
const MONEY = /[$€£¥][ ]?[\d,.]*$|(?:USD|EUR|GBP|CAD)[ ]?[\d,.]*$/;
const UNIT = `(?:,?[ ]+(?:${ci('apt|apartment|suite|ste|unit|floor|fl|room|rm')}\\.?[ ]*#?|#)[ ]?[\\w-]+)?`;
const CSZ = `[A-Z][\\p{L}.'\u2019-]*(?:[ ][A-Z][\\p{L}.'\u2019-]*){0,3},?[ ]+(?:${STATES})\\.?,?[ ]+\\d{5}(?:-\\d{4})?(?!\\d)`;
const STREET = STREETS + '|' + STREETS.toUpperCase();
const SPOKEN = ci('(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)');

const RULES: Rule[] = [
  rule('SSN', `(?<!\\d)\\d{3}(?:\\s?(?:${DASH}|[.])\\s?|[ ])\\d{2}(?:\\s?(?:${DASH}|[.])\\s?|[ ])\\d{4}(?!\\d)`, v => /^(000|666|9)/.test(v) ? 0.9 : 0.99),
  rule('SSN', `(?:[Xx*\u2022#]{3}[ -]?[Xx*\u2022#]{2}[ -]?)(?<v>\\d{4})(?!\\d)`, 0.95),
  labelled('SSN', 'ssn|s\\.s\\.n\\.?|social security|itin|taxpayer(?: identification| id)?', '\\d(?:[ -]?\\d){8}(?!\\d)', 0.99),
  labelled('EIN', 'f?ein|e\\.i\\.n\\.?|(?:federal )?(?:employer|tax)(?: identification| id)?|tin', '\\d{2}[ -]?\\d{7}(?!\\d)', 0.99),
  rule('EIN', `(?<![\\d-])\\d{2}${DASH}\\d{7}(?![\\d-])`, 0.95),
  labelled('PASSPORT', '(?:[a-z.]+ )?passport(?: card| book)?', CODE + '{5,8}(?![A-Za-z0-9])'),
  rule('PASSPORT', 'P[A-Z<][A-Z<]{3}[A-Z<]{20,39}\\n?[A-Z0-9<]{28,44}', 0.99),
  rule('PASSPORT', '(?<![A-Za-z0-9])[A-Z]\\d{8}(?![A-Za-z0-9])', 0.8),
  labelled('DRIVER_LICENSE', "driver(?:'|\u2019)?s?(?:'|\u2019)? licen[sc]e|driving licen[sc]e|dl|d\\.l\\.|dln|state id(?:entification)?(?: card)?", `(?:\\(?[A-Z]{2}\\)?[ :#-]+)?${CODE}{4,19}(?![A-Za-z0-9])`),
  labelled('BAR_NUMBER', '(?:state )?bar(?: roll| card| registration| license)? (?=n|#|i|c)(?:card )?|sbn|attorney (?:registration|reg\\.?|id|identification)|ardc|juris', '[A-Z]{0,2}\\d{4,9}(?![A-Za-z0-9])'),
  labelled('BAR_NUMBER', '(?:state )?bar', '[A-Z]{0,2}\\d{5,9}(?![A-Za-z0-9])'),
  labelled('DOB', 'd\\.?o\\.?b\\.?|date of birth|birth ?date|birthday|born(?: on)?', DATE),
  labelled('ID_NUMBER', '(?:insurance )?(?:policy|member|patient|medical record|mrn|employee|alien(?: registration)?|uscis|a-|beneficiary|medicare|medicaid|student|badge|inmate|booking|vin|(?:license )?plate|loan|customer|client|group|receipt)(?=[ ]*(?:n|#|i|:))', CODE + '{3,24}'),
  rule('ID_NUMBER', '(?<![A-Z0-9])[1-9][A-Z][A-Z0-9]\\d-?[A-Z][A-Z0-9]\\d-?[A-Z]{2}\\d{2}(?![A-Z0-9])', 0.95),
  rule('ID_NUMBER', '(?<![\\d.])(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)(?![\\d.]\\d)', 0.9),
  rule('ID_NUMBER', '(?<![\\w@.])@[A-Za-z0-9_][A-Za-z0-9_.]{1,29}[A-Za-z0-9_]', 0.85),
  rule('ID_NUMBER', '(?<![A-Za-z0-9])A[ -]?\\d{2,3}[ -]?\\d{3}[ -]?\\d{3}(?!\\d)', 0.9),
  rule('ID_NUMBER', '(?<![A-Z0-9])(?=[A-Z0-9]*\\d)(?=[A-Z0-9]*[A-Z])[A-HJ-NPR-Z0-9]{11}\\d{6}(?![A-Z0-9])', 0.85),
  labelled('ID_NUMBER', '(?:account|acct\\.?|card|ssn|social security|number|passport|license)[^.\\n]{0,30}(?:ending(?: in| with)?|last (?:four|4)(?: digits)?)', '\\d{4}(?!\\d)'),

  labelled('BANK_ACCOUNT', '(?:account|acct\\.?|a/c)', '\\d(?:[ -]?\\d){4,16}(?!\\d)'),
  labelled('ROUTING', '(?:bank )?(?:routing|aba|rtn)(?: transit)?', '\\d{9}(?!\\d)'), labelled('ROUTING', 'sort code', '\\d{2}[ -]?\\d{2}[ -]?\\d{2}(?!\\d)'),
  labelled('SWIFT', '(?:swift|bic)(?:[ /]+(?:code|bic))*', '[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?(?![A-Za-z0-9])'),
  rule('CARD', '(?<!\\d)\\d(?:[ -]?\\d){12,18}(?!\\d)', v => luhn(v) ? 0.99 : 0),
  rule('CRYPTO', `(?<![A-Za-z0-9])[13]${B58}{25,34}(?![A-Za-z0-9])`, v => base58check(v) ? 0.99 : 0.85),
  rule('CRYPTO', `(?<![A-Za-z0-9])T${B58}{33}(?![A-Za-z0-9])`, v => base58check(v) ? 0.99 : 0.85),
  rule('CRYPTO', '(?<![A-Za-z0-9])(?:bc1|tb1|ltc1|addr1|cosmos1)[a-z0-9]{11,100}(?![a-z0-9])', 0.97, 'i'),
  rule('CRYPTO', '(?<![A-Za-z0-9])(?:0x)?(?:[a-fA-F0-9]{64}|[a-fA-F0-9]{40})(?![A-Za-z0-9])', 0.9),
  rule('CRYPTO', `(?<![A-Za-z0-9])4[0-9AB]${B58}{93}(?![A-Za-z0-9])`, 0.95),
  rule('CRYPTO', `(?<![A-Za-z0-9])(?=${B58}*\\d)(?=${B58}*[a-z])(?=${B58}*[A-Z])${B58}{43,44}(?![A-Za-z0-9])`, 0.85),
  labelled('CRYPTO', '(?:solana|sol|crypto|wallet|bitcoin|btc|ethereum|eth)(?: wallet)?(?: address)?', '(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{26,64}'),
  labelled('CRYPTO', '(?:seed|recovery|mnemonic|secret)(?: recovery)?(?: phrase| words)', '(?:[a-z]{3,8}\\s{1,60}){11,23}[a-z]{3,8}'),

  rule('EMAIL', "[\\p{L}\\p{N}._%+'-]+@(?:[\\p{L}\\p{N}-]+\\.)+\\p{L}{2,}", 0.99),
  rule('EMAIL', '[\\w.+-]+[ ]?(?:\\[|\\()[ ]?(?:at|@)[ ]?(?:\\]|\\))[ ]?[\\w-]+(?:[ ]?(?:\\[|\\()?[ ]?(?:dot|\\.)[ ]?(?:\\]|\\))?[ ]?[a-z]{2,}){1,3}', 0.9, 'i'),
  rule('PHONE', `(?<![\\d.])(?:\\+?1[-. ]?)?(?:\\(\\d{3}\\)[ ]?|\\d{3}(?:${DASH}|[. ]))\\d{3}(?:${DASH}|[. ])\\d{4}(?:[ ,]*${ci('(?:ext|x|extension)')}\\.?[ ]?\\d{1,6})?(?!\\d)`, 0.97),
  rule('PHONE', '(?<![\\w+])\\+\\d{1,3}(?:[ .()-]{0,2}\\d){6,13}(?!\\d)', 0.95),
  labelled('PHONE', '(?:tel|telephone|phone|cell|mobile|fax|call|text)\\.?(?: me| us| him| her)?(?: at| on)?', '\\+?\\(?\\d(?:[ .()/-]{0,2}\\d){6,13}(?!\\d)'),
  rule('ADDRESS', `(?<![\\d$.,/-])\\d{1,6}(?:-\\d{1,5})?[A-Z]?(?:[ ]1/2)?[ ]+(?:(?:[NSEW]|NE|NW|SE|SW|North|South|East|West)\\.?[ ]+)?(?:(?:[A-Z][\\p{L}'\u2019.-]*|\\d{1,4}(?:st|nd|rd|th|ST|ND|RD|TH))[ ]+){0,5}?(?:${STREET})(?!\\p{L})\\.?(?:[ ](?:NE|NW|SE|SW|[NSEW])(?![\\p{L}.]))?${UNIT}(?:,?\\s{1,60}${CSZ})?`, 0.95),
  rule('ADDRESS', CSZ, 0.9),
  rule('ADDRESS', `${ci('p\\.?[ ]?o\\.?[ ]?box|post office box|rural route|rr')}[ ]+#?\\d+[A-Z]?(?:,?\\s{1,60}${CSZ})?`, 0.97),
  rule('ADDRESS', `(?<![\\p{L}\\p{N}])(?:(?:[Hh]ome|[Mm]ailing|[Ss]treet|[Rr]esidence|[Bb]illing|[Pp]roperty)[ ]+)?(?<![Mm]ail[ ]|[Ww]allet[ ]|IP[ ]|BTC[ ]|ETH[ ])[Aa]ddress(?:[ ]is)?[ ]*:?[ ]*(?<v>(?=[^\\n]*\\d)(?!\\S*@)(?:\\d|[A-Z])[^\\n;]{5,100})`, 0.85),
  rule('ADDRESS', `${ci('(?:resid(?:es|ing)|lives|living|located) at')}[ ]+(?<v>(?=[^\\n]{0,40}\\d)[^\\n;.]{5,80})`, 0.8),
  rule('ADDRESS', '(?<!\\p{L})(?!The[ ])(?:\\p{Lu}\\p{Ll}+[ ]){1,3}(?:Street|Avenue|Drive|Road|Boulevard|Lane|Parkway|Highway)(?!\\p{L})', 0.8),
  rule('ADDRESS', '(?<![A-Za-z0-9])[A-Z]{1,2}\\d[A-Z\\d]?[ ]\\d[A-Z]{2}(?![A-Za-z0-9])', 0.85),

  rule('MATTER', `(?<![\\w:])${DOCKET}(?!\\w)`, 0.98),
  labelled('MATTER', '(?:case|cause|docket|matter|index|civil action|criminal action|appeal|court file|file|claim|adversary)[ ]*(?=n|#|i|r)(?:ref(?:erence)?\\.?)?', `${CASE_ID}(?:(?:,[ ]*(?:and[ ])?|[ ]and[ ]|[ ]?&[ ]?|;[ ]*)${CASE_ID})*`),
  labelled('MATTER', '(?:case|cause|docket|matter|civil action|our file|your file|our ref|your ref)', `(?=[A-Za-z0-9:./-]*\\d[A-Za-z0-9:./-]*\\d)${CASE_ID}`, 0.9),
  rule('MATTER', '(?<![A-Za-z0-9-])\\d{2,4}-?(?:CV|CR|CA|CI|CF|DR|PR|SC|FA|JV|L|C)-?\\d{3,7}(?:-[A-Z0-9]{1,4})*(?![A-Za-z0-9])', 0.92),

  rule('NUMBER', `${SPOKEN}(?:[ ,-]+${SPOKEN}){5,}`, 0.8),
  // Long digit strings nobody labelled. Amounts of money and ordinary dates stay.
  rule('NUMBER', `(?<![\\d.])\\d(?:(?:${DASH}|[ ./])?\\d){6,}(?!\\d)`, v => /^(?:(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2}|(?:19|20)\d{2}[-/ ]+(?:19|20)\d{2})$/.test(v) ? 0 : 0.75),
  rule('NUMBER', '(?<![A-Za-z0-9])[A-Z]{1,6}[-_]?\\d{6,}(?![A-Za-z0-9])', 0.75),
  rule('NUMBER', '(?<![A-Za-z0-9-])(?=(?:[A-Z-]*\\d){4})(?=[\\d-]*[A-Z])[A-Z0-9]{1,20}(?:-[A-Z0-9]{1,20}){1,5}(?![A-Za-z0-9-])', 0.75),
];

/* ---- Names ---- */
const W = "(?:(?:de|del|de la|van|von|van der|der|la|di|da|bin|al|el)[ ])?(?:\\p{Lu}\\.|\\p{Lu}[\\p{L}'\u2019-]+(?![\\p{L}\\p{N}]))";
const FULL = `${W}(?:[ ]${W}){0,4}(?:,?[ ](?:Jr|Sr|II|III|IV)\\b\\.?)?`;
const SUFFIX = 'Inc|Incorporated|LLC|L\\.L\\.C|Corp|Corporation|Co|Company|Ltd|Limited|LP|L\\.P|GmbH|S\\.A|N\\.A|PLC|Trust|Foundation|Bank';
const FIRM = 'LLP|L\\.L\\.P|PLLC|P\\.L\\.L\\.C|P\\.C|PC|P\\.A';
const ORGNAME = `(?:\\p{Lu}[\\p{L}\\d'\u2019.-]*|\\d+[\\p{Lu}][\\p{L}\\d]*)(?:(?:,?[ ](?:&[ ]|and[ ]|of[ ]|the[ ])?)(?:\\p{Lu}[\\p{L}\\d'\u2019.-]*)){0,6}?`;
const named = (type: EntityType, label: string, conf = 0.92): Rule => rule(type, `(?<![\\p{L}])${ci(label)}[ \\t]*[:,\u2013-]?[ \\t]*(?<v>${FULL})`, conf);
const ROLE = "(?:'s|\u2019s)?(?: full| legal)?(?: name)?(?: is| was)?";
const NAME_RULES: Rule[] = [
  rule('PERSON', `(?<!\\p{L})(?:Mr|Mrs|Ms|Mx|Miss|Dr|Prof|Hon|Sir|Rev|Judge|Justice|Officer|Detective|Sgt|MR|MRS|MS|DR|HON|JUDGE)\\.?[ ]+(?<v>${FULL})`, 0.95),
  named('CLIENT', `(?:our |the |potential |prospective |new )?(?:client|claimant|insured|testator|applicant|decedent)${ROLE}`),
  named('PARTY', `(?:plaintiff|defendant|petitioner|respondent|appellant|appellee|debtor|creditor|movant|landlord|tenant|buyer|seller|opposing party|adverse party)s?${ROLE}`),
  named('COUNSEL', `(?:attorney|counsel|lawyer|solicitor|barrister|represented by|attorneys?[- ]in[- ]charge)(?: of record)?(?: for (?:the )?(?:plaintiff|defendant|petitioner|respondent|client|appellant|appellee)s?)?${ROLE}`),
  rule('COUNSEL', `(?<v>${FULL}),?[ ]+(?:Esq\\b|ESQ\\b|Esquire|Attorney at Law|ATTORNEY AT LAW|Attorney-at-Law)`, 0.95),
  rule('COUNSEL', `/s/[ ]*(?<v>${FULL})`, 0.95),
  named('PERSON', "(?:(?:full |first |last |maiden |legal |patient )?name|from|to|cc|bcc|attn|attention|signed|witness|deponent|affiant|spouse|husband|wife|father|mother|son|daughter|child|brother|sister|guardian|patient|employee|contact|prepared by|reviewed by|interviewed|dear|i,|by)(?: name)?[ ]*[:]?"),
  rule('PARTY', `(?<v>(?:${ORGNAME}(?:,?[ ](?:${SUFFIX}|${FIRM})\\b\\.?)?))(?:,?[ ]et al\\.?)?,?\\s{1,60}(?:v|vs|V|VS)\\.?\\s`, 0.92),
  rule('PARTY', `(?<=[^\\n]\\s(?:v|vs|V|VS)\\.?\\s{1,60})(?<v>${ORGNAME}(?:,?[ ](?:${SUFFIX}|${FIRM})\\b\\.?)?)(?=[,.;:)\\s]|$)`, 0.92),
  rule('PARTY', `(?<=^|\\n)[ \\t]*(?<v>\\p{Lu}[\\p{Lu}\\d .,'\u2019&-]{3,80}?),?[ \\t]*(?:et al\\.,?)?\\n[\\s)]*(?:Plaintiff|Defendant|Petitioner|Respondent|Appellant|Appellee|Debtor)s?[.,]?[ \\t]*(?=\\n|$)`, 0.92),
  rule('COUNSEL', `(?<v>(?:The[ ])?Law[ ](?:Offices?|Firm|Group)[ ]of[ ]${ORGNAME}(?:,?[ ](?:${FIRM})\\b\\.?)?)(?=[,.;:)\\s]|$)`, 0.95),
  rule('COUNSEL', `(?<v>${ORGNAME},?[ ](?:${FIRM})(?!\\p{L})\\.?)`, 0.95),
  rule('ORG', "(?<![\\p{L}.])(?<v>(?:St\\.[ ])?(?:\\p{Lu}[\\p{L}'\u2019&-]+[ ]){1,4}(?:Medical Center|Hospital|Clinic|University|College|High School|Elementary|Church|Academy|Associates|Partners|Industries|Enterprises|Pharmacy))(?!\\p{L})", 0.85),
  rule('ORG', `(?<v>${ORGNAME},?[ ](?:${SUFFIX}|${SUFFIX.toUpperCase()})(?!\\p{L})\\.?)`, 0.92),
];
const NAME_TYPES = new Set<EntityType>(['CLIENT', 'COUNSEL', 'PARTY', 'PERSON', 'ORG']);
const RANK: EntityType[] = ['CUSTOM', 'CLIENT', 'COUNSEL', 'PARTY', 'ORG', 'PERSON', 'SSN', 'CARD', 'IBAN', 'EMAIL', 'CRYPTO', 'EIN', 'PASSPORT', 'DRIVER_LICENSE', 'BAR_NUMBER', 'ROUTING', 'BANK_ACCOUNT', 'SWIFT', 'DOB', 'MATTER', 'PHONE', 'ID_NUMBER', 'ADDRESS', 'NUMBER'];
const common = (w: string): boolean => COMMON.has(w.toLowerCase().replace(/[.,:;]+$/, '').replace(/['\u2019]s?$/, ''));
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const literal = (s: string, flags = 'giu'): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s.trim()).replace(/\s+/g, '\\s+').replace(/['\u2019]/g, "['\u2019]").replace(/-/g, DASH)}(?![\\p{L}\\p{N}])`, flags);

/** Cut words like "The" or "Agreement" off both ends of a name. Returns null when nothing name-like is left. */
function trimName(text: string, start: number, org: boolean): { start: number; end: number } | null {
  const parts = [...text.matchAll(/\S+/g)];
  let a = 0, b = parts.length;
  while (a < b && (common(parts[a]![0]) && !(b - a > 1 && FIRST.has(parts[a]![0].toLowerCase())) )) a++;
  if (!org) while (b > a && common(parts[b - 1]![0]) && !(b - a > 1 && FIRST.has(parts[a]![0].toLowerCase()))) b--;
  if (a >= b || !/\p{L}{2}/u.test(parts.slice(a, b).map(p => p[0]).join(''))) return null;
  const last = parts[b - 1]!, end = last.index + last[0].replace(org ? /[,;:]+$/ : /(?<!\b(?:Jr|Sr|\p{Lu}))[.,;:]+$|[,;:]+$/u, '').replace(/['\u2019]s$/, '').length;
  return { start: start + parts[a]!.index, end: start + end };
}

const CITATION = /(?<!\p{L})\p{Lu}[\p{L}'\u2019.&-]*(?:[ ](?:\p{Lu}[\p{L}'\u2019.&-]*|of|and|the|&)){0,12}[ ]v\.[ ]\p{Lu}[\p{L}'\u2019.&-]*(?:[ ](?:\p{Lu}[\p{L}'\u2019.&-]*|of|and|the|&)){0,12},[ ]\d{1,4}[ ][A-Z][\w. ]{1,14}[ ]\d{1,5}/gu;

export function detect(text: string, rules: Rules, mode: Mode, extras: Extra[] = [], session: Known[] = [], second = false): Detection {
  const spans: Span[] = [];
  const run = (r: Rule, add: (start: number, end: number, conf: number, value: string) => void): void => {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) {
      const [start, end] = m.indices!.groups?.['v'] ?? m.indices![0]!, value = text.slice(start, end);
      const conf = typeof r.conf === 'number' ? r.conf : r.conf(value);
      if (conf > 0) add(start, end, conf, value);
    }
  };
  const every = (value: string, type: EntityType, conf: number, owner?: string, flags = 'giu'): void => {
    for (const m of text.matchAll(literal(value, flags))) spans.push({ start: m.index, end: m.index + m[0].length, type, conf, ...(owner ? { owner } : {}) });
  };

  for (const r of RULES) run(r, (start, end, conf, value) => {
    if (r.type === 'NUMBER' && MONEY.test(text.slice(Math.max(0, start - 20), start))) return;
    spans.push({ start, end, type: r.type, conf });
    // A labelled value is the same secret when it appears again without its label.
    if (/\d/.test(value) && value.length >= 6 && !['NUMBER', 'ADDRESS'].includes(r.type)) every(value, r.type, conf);
  });
  // IBAN: the greedy match can run into the next word, so shorten it until the checksum agrees.
  for (const m of text.matchAll(/(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}(?![a-z0-9])/g)) {
    let v = m[0]; while (v.replace(/ /g, '').length >= 15 && !mod97(v)) v = v.slice(0, -1).trimEnd();
    if (v.replace(/ /g, '').length >= 15) spans.push({ start: m.index, end: m.index + v.length, type: 'IBAN', conf: 0.99 });
    else if (digits(m[0]).length >= 12) spans.push({ start: m.index, end: m.index + m[0].length, type: 'IBAN', conf: 0.8 });
  }
  const iban = new RegExp(`${ci('iban')}${GAP}(?<v>[A-Z]{2}\\d{2}(?:[ -]?[A-Z0-9]){8,30})`, 'gdu');
  for (const m of text.matchAll(iban)) { const [start, end] = m.indices!.groups!["v"]!; spans.push({ start, end, type: 'IBAN', conf: 0.9 }); }

  /* The user's own rules */
  const role = { client: 'CLIENT', counsel: 'COUNSEL', party: 'PARTY', other: 'PERSON' } as const;
  for (const n of rules.names) {
    const e = typeof n === 'string' ? { name: n, aliases: [], kind: 'person', role: 'other' } as const : n;
    const type: EntityType = e.role === 'other' && e.kind === 'company' ? 'ORG' : role[e.role];
    for (const form of [e.name, ...e.aliases]) every(form, type, 1, canonical(type, e.name));
  }
  for (const k of rules.keywords) every(k, 'CUSTOM', 1);
  for (const x of rules.extra) every(typeof x === 'string' ? x : x.text, 'CUSTOM', 1);
  for (const c of rules.matter_codes) {
    const src = [...c].map(ch => ch === '#' ? '\\d' : ch === '-' ? DASH : esc(ch)).join('');
    for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${src}(?![\\p{L}\\p{N}])`, 'giu'))) spans.push({ start: m.index, end: m.index + m[0].length, type: 'MATTER', conf: 1 });
  }
  for (const x of extras) every(x.text, x.type, x.confidence);

  /* Names found by structure */
  const cited = mode === 'balanced' ? [...text.matchAll(CITATION)].map(m => [m.index, m.index + m[0].length] as const) : [];
  const inCitation = (s: number, e: number): boolean => cited.some(([a, b]) => s < b && e > a);
  const names: Span[] = [];
  for (const r of NAME_RULES) run(r, (start, _end, conf, value) => {
    const org = r.type === 'ORG' || (r.type !== 'PERSON' && new RegExp(`(?:${SUFFIX}|${FIRM})\\.?$|^(?:The )?Law `, 'iu').test(value));
    const t = trimName(value, start, org);
    if (t && !inCitation(t.start, t.end)) names.push({ ...t, type: org && r.type === 'PARTY' ? 'PARTY' : r.type, conf });
  });
  // A common first name beside another capitalized word, or "LAST, First".
  for (const m of text.matchAll(new RegExp(`(?<![\\p{L}'\u2019])(\\p{Lu}[\\p{L}'\u2019-]+)(?:[ ]\\p{Lu}\\.?){0,2}(?:[ ]${W}){1,2}`, 'gu'))) {
    if (!FIRST.has(m[1]!.toLowerCase())) continue;
    const words = m[0].replace(/['\u2019]s$/, '').split(' '); while (words.length > 1 && common(words.at(-1)!)) words.pop();
    if (words.length > 1 && !(common(words[0]!) && words.length === 2 && common(words[1]!)) && !inCitation(m.index, m.index + 1)) names.push({ start: m.index, end: m.index + words.join(' ').length, type: 'PERSON', conf: 0.88 });
  }
  for (const m of text.matchAll(/(?<!\p{L})(\p{Lu}[\p{L}'\u2019-]+),[ ](\p{Lu}[\p{L}-]+)(?:[ ]\p{Lu}\.)?/gu))
    if (FIRST.has(m[2]!.toLowerCase()) && !common(m[1]!) && !inCitation(m.index, m.index + 1)) names.push({ start: m.index, end: m.index + m[0].length, type: 'PERSON', conf: 0.85 });

  /* Every later mention of a found name: full form, without middle names, surname or first name alone */
  const known = [...names, ...spans.filter(s => NAME_TYPES.has(s.type))].map(s => { const value = text.slice(s.start, s.end); return { value, type: s.type, owner: s.owner ?? canonical(s.type, value) }; });
  for (const k of session) for (const value of k.forms) known.push({ value, type: k.type, owner: k.owner });
  const forms = new Map<string, Set<string>>(), best = new Map<string, EntityType>();
  for (const s of known) {
    const { value, owner } = s, old = best.get(owner);
    if (!old || RANK.indexOf(s.type) < RANK.indexOf(old)) best.set(owner, s.type);
    const add = (f: string): void => { if (f.length > 2) (forms.get(f) ?? forms.set(f, new Set()).get(f)!).add(owner); };
    add(value);
    const isOrg = s.type === 'ORG' || new RegExp(`(?:${SUFFIX}|${FIRM})\\.?$|^(?:The )?Law `, 'iu').test(value);
    if (isOrg) {
      const short = value.replace(new RegExp(`,?[ ](?:${SUFFIX}|${FIRM})\\.?$`, 'iu'), ''); if (!short.split(' ').every(common)) add(short);
      const first = short.split(/[ ,]/)[0]!; if (first.length > 3 && !common(first) && !FIRST.has(first.toLowerCase())) add(first);
    } else {
      const w = value.replace(/,?[ ](?:Jr|Sr|II|III|IV)\.?$/, '').replace(/^([^,]+), (.+)$/, '$2 $1').split(/\s+/).filter(x => !/^\p{Lu}\.?$/u.test(x));
      if (w.length > 1) { add(`${w[0]} ${w.at(-1)}`); for (const x of [w[0]!, w.at(-1)!]) if (!common(x) || x === w.at(-1) && !/^(?:court|state|county|agreement)$/i.test(x)) add(x); }
    }
  }
  const title = (s: string): string => s.toLowerCase().replace(/(^|[\s'\u2019-])\p{L}/gu, c => c.toUpperCase());
  const index = new Map<string, { re: RegExp; type: EntityType; owner: string }[]>(); // by first word, so a long witness list stays quick
  for (const [form, owners] of forms) {
    // "Quintanar" belongs to "Marisol Quintanar" unless two people share the surname.
    const self = canonical('PERSON', form), others = [...owners].filter(o => o !== self), owner = others.length === 1 ? others[0]! : self, type = best.get(owner) ?? best.get([...owners][0]!)!;
    for (const f of new Set([form, form.toUpperCase(), title(form)])) { const w = /[\p{L}\p{N}]+/u.exec(f)?.[0]; if (w && f.startsWith(w)) (index.get(w) ?? index.set(w, []).get(w)!).push({ re: literal(f, 'uy'), type, owner }); }
  }
  for (const w of text.matchAll(/[\p{L}\p{N}]+/gu)) for (const f of index.get(w[0]) ?? []) {
    f.re.lastIndex = w.index; const m = f.re.exec(text);
    if (m && !inCitation(m.index, m.index + 1)) names.push({ start: m.index, end: m.index + m[0].length, type: f.type, conf: 0.9, owner: f.owner });
  }
  for (const n of names) spans.push({ ...n, type: best.get(n.owner ?? canonical(n.type, text.slice(n.start, n.end))) ?? n.type });

  /* Merge: overlapping finds become one span covering all of them, so no fragment is left behind */
  const keep = new Set(rules.keep.map(k => k.toLowerCase().replace(/\s+/g, ' ').trim()));
  const kept = (s: string): boolean => keep.has(s.toLowerCase().replace(/\s+/g, ' ').trim());
  const merged: Span[] = [];
  for (const s of spans.filter(s => s.end > s.start && !kept(text.slice(s.start, s.end))).sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged.at(-1);
    if (!last || s.start >= last.end) { merged.push({ ...s }); continue; }
    const grew = s.end > last.end, ranked = RANK.indexOf(s.type) < RANK.indexOf(last.type), inside = !grew && s.end - s.start < last.end - last.start, around = grew && s.start === last.start;
    // "PO Box" inside "PO Box 4471" does not make the address a person: the longer find names the type.
    const wins = NAME_TYPES.has(s.type) && NAME_TYPES.has(last.type) ? ranked : s.type === 'NUMBER' ? false : last.type === 'NUMBER' ? true : inside ? false : around || ranked;
    if (wins) last.type = s.type;
    // The owner is only right for the exact words it was matched on.
    if (grew || (s.start === last.start && s.end === last.end && !last.owner)) { if (s.start === last.start && s.owner && !(!grew && last.owner)) last.owner = s.owner; else delete last.owner; }
    last.end = Math.max(last.end, s.end); last.conf = Math.max(last.conf, s.conf);
  }

  /* What is left: capitalized words nobody could explain, and sensitive labels with something odd after them */
  let masked = '', at = 0; const mark = '\u0001';
  for (const s of merged) { masked += text.slice(at, s.start) + mark.repeat(s.end - s.start); at = s.end; }
  masked += text.slice(at);
  for (const k of rules.keep) masked = masked.replace(literal(k), m => mark.repeat(m.length));
  const candidates = new Map<string, string>();
  const note = (s: string, i: number): void => { if (!kept(s) && !inCitation(i, i + s.length)) candidates.set(s.toLowerCase(), s); };
  for (const m of masked.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}'\u2019-]+(?:[ ]\p{Lu}\.)?(?:[ ]\p{Lu}[\p{L}'\u2019-]+)+/gu)) {
    let group: string[] = [], pos = m.index, start = pos;
    for (const w of [...m[0].split(' '), '']) {
      if (w && !common(w)) { if (!group.length) start = pos; group.push(w); } else { if (group.length > 1) note(group.join(' '), start); group = []; }
      pos += w.length + 1;
    }
  }
  const grouped = new Set([...candidates.values()].flatMap(c => c.split(' ')));
  for (const m of masked.matchAll(/(?<=[\p{Ll}\d,:;][ ]|[("\u201C])\p{Lu}[\p{Ll}'\u2019-]{2,}(?:['\u2019]s)?(?![\p{L}\p{N}])/gu)) if (!common(m[0]) && !grouped.has(m[0])) note(m[0].replace(/['\u2019]s$/, ''), m.index);
  for (const m of masked.matchAll(/(?<![\p{L}\p{N}])(\p{Lu}[\p{L}'\u2019-]+)[ ](?:also |then |never |later )?(?:said|says|told|asked|asks|called|signed|emailed|wrote|met|agreed|refused|testified|denied|admitted|stated|claims|thinks|wants|paid|lives|works|explained|confirmed|believes)\b/gu)) if (!common(m[1]!)) note(m[1]!, m.index);
  const emptyLabels = [...masked.matchAll(new RegExp(`(?<!\\p{L})${ci('(?:ssn|social security number|ein|passport (?:no\\.?|number)|driver(?:\'|\u2019)?s licen[sc]e (?:no\\.?|number)|account (?:no\\.?|number)|routing (?:no\\.?|number)|iban|date of birth|dob|bar (?:no\\.?|number)|(?:case|docket|matter) (?:no\\.?|number))')}[ ]*[:#][ ]*(?=[^\\n\u0001]*[\\p{L}\\p{N}])(?!${ci('(?:n/a|none|unknown|not |redacted|withheld|\\[)')})([^\\n\u0001]{2,40})(?!\u0001)`, 'gu'))].filter(m => !kept(m[1]!)).map(m => m[0]);
  const guesses = [...candidates.values()];
  // Balanced mode swaps unexplained names for tokens too. Strict mode leaves them for the gate to hold on.
  if (mode === 'balanced' && guesses.length && !second) return { ...detect(text, rules, mode, [...extras, ...guesses.map(g => ({ text: g, type: 'PERSON' as const, confidence: 0.6 }))], session, true), candidates: guesses };
  return { spans: merged, candidates: guesses, emptyLabels };
}
