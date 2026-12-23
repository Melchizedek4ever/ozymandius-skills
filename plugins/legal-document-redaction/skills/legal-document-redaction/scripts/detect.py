# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Detection rules. Pure text in, spans out. Never prints or stores anything."""
import re
from dataclasses import dataclass, field

W = r"[^\W_]"                              # one letter or digit, any language
NB, NA = rf"(?<!{W})", rf"(?!{W})"         # not inside a longer word
DASH = "[-\u2010-\u2015\u2212]"
SP = "[ \u00a0\u2007\u202f]"
JOIN = rf"(?:{DASH}\n?|{SP})"

CRITICAL = ("SSN", "TAX_ID", "CREDIT_CARD", "BANK_ACCOUNT", "ID_NUMBER", "DATE_OF_BIRTH")
COURT_TYPES = {"SSN", "TAX_ID", "CREDIT_CARD", "BANK_ACCOUNT", "DATE_OF_BIRTH"}
# Found because of a nearby label, so the same value is also removed where the label is missing.
SPREAD = {"SSN", "TAX_ID", "BANK_ACCOUNT", "ID_NUMBER", "DATE_OF_BIRTH", "CREDIT_CARD"}

MONTH = (r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|"
         r"Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?")
DATE = (rf"(?:\d{{1,2}}[/.-]\d{{1,2}}[/.-](?:\d{{4}}|\d{{2}})|\d{{4}}-\d{{2}}-\d{{2}}|"
        rf"{MONTH}\s+\d{{1,2}}(?:st|nd|rd|th)?,?\s+\d{{4}}|"
        rf"\d{{1,2}}(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?{MONTH},?\s+\d{{4}})")
LINK = r"(?:\s*(?:numbers?|nos?\.?|num\.?|#|is|was|of|:|=|\(s\)|-|\u2013))*\s*"


def rx(pattern, flags=re.I):
    return re.compile(pattern, flags)


# (type, pattern). When a group named v exists, only that part is the sensitive value.
AUTO = [
    ("SSN", rx(rf"{NB}(?!000|666|9)\d{{3}}(?:{DASH}\n?(?!00)\d{{2}}{DASH}\n?|{SP}(?!00)\d{{2}}{SP})(?!0000)\d{{4}}{NA}")),
    ("SSN", rx(rf"\b(?:ssn|ss#|social\s+security){LINK}(?P<v>(?!000|666|9)\d{{3}}(?!00)\d{{2}}(?!0000)\d{{4}}){NA}")),
    ("TAX_ID", rx(rf"\b(?:f?ein|itin|tin|tax(?:payer)?[\s-]+id(?:entification)?|employer\s+id(?:entification)?){LINK}"
                  rf"(?P<v>\d{{2}}{DASH}?\d{{7}}|9\d{{2}}{JOIN}?\d{{2}}{JOIN}?\d{{4}}){NA}")),
    ("EMAIL", re.compile(r"(?<![A-Za-z0-9.!#$%&'*+/=?^_`{|}~-])[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@"
                         r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(?![A-Za-z0-9-])")),
    ("PHONE", rx(rf"{NB}(?:\+?1(?:{JOIN}|\.))?(?:\([2-9]\d{{2}}\){SP}?|[2-9]\d{{2}}(?:{JOIN}|\.))[2-9]\d{{2}}(?:{JOIN}|\.)\d{{4}}{NA}")),
    ("PHONE", rx(rf"(?<![\w+])\+[1-9]\d{{0,2}}(?:(?:{JOIN}|\.)?\(?\d{{1,5}}\)?){{2,6}}{NA}")),
    ("DATE_OF_BIRTH", rx(rf"\b(?:date\s+of\s+birth|birth\s*date|birthday|d\.?o\.?b\b\.?|born(?:\s+on)?){LINK}(?P<v>{DATE}){NA}")),
    ("ROUTING_NUMBER", rx(rf"\b(?:routing|aba)(?:\s+transit)?{LINK}(?P<v>\d{{9}}){NA}")),
    ("BANK_ACCOUNT", rx(rf"\b(?:account|acct|a/c)\b\.?{LINK}(?!{DATE})(?P<v>[A-Z]{{0,4}}{DASH}?\d(?:{JOIN}?\d){{4,19}}){NA}")),
    ("ID_NUMBER", rx(rf"\b(?:passport|driver['\u2019]?s?['\u2019]?\s+licen[cs]e|alien\s+registration){LINK}"
                     rf"(?P<v>(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{{4,14}}){NA}")),
]
IBAN = re.compile(rf"{NB}[A-Z]{{2}}\d{{2}}(?:{SP}?[A-Z0-9]{{2,4}}){{3,8}}{NA}")
DIGIT_RUN = re.compile(rf"{NB}\d+(?:{JOIN}\d+)*{NA}")

STREET = (r"(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct|Boulevard|Blvd|Way|Place|Pl|Terrace|"
          r"Circle|Cir|Parkway|Pkwy|Highway|Hwy)\b")
# Possible matches. Reported for a person to decide, never removed on their own.
REVIEW = [
    ("ADDRESS", re.compile(rf"{NB}\d{{1,6}}\s+(?:[NSEW]\.?\s+)?(?:[A-Z0-9][\w.'\u2019-]*\s+){{1,4}}?{STREET}"
                           rf"(?:,?\s+(?:Suite|Ste|Apt|Unit|#)\.?\s*\w+)?(?:,\s*[A-Z][\w .]{{1,30}},\s*[A-Z]{{2}}\s+\d{{5}}(?:-\d{{4}})?)?")),
    ("NAME", re.compile(rf"\b(?:Mr|Mrs|Ms|Miss|Dr)\.?{SP}[A-Z][\w'\u2019-]+(?:{SP}[A-Z][\w'\u2019-]+)?")),
    ("POSSIBLE_MINOR", rx(r"\b(?:minor\s+(?:child(?:ren)?|son|daughter|plaintiff)|a\s+minor|aged?\s+(?:1[0-7]|[1-9])(?!\d)|"
                          r"(?:1[0-7]|[1-9])[\s-]years?[\s-]old)\b")),
    ("POSSIBLE_TAX_ID", rx(rf"{NB}(?:\d{{2}}{DASH}\d{{7}}|9\d{{2}}([- ])(?:5\d|6[0-5]|7\d|8[0-8]|9[0-24-9])\1\d{{4}}){NA}")),
]
NAME_STOP = {"the", "and", "inc", "llc", "llp", "ltd", "corp", "company", "corporation", "trust", "family", "estate",
             "holdings", "group", "bank", "partners", "associates", "mr", "mrs", "ms", "miss", "dr", "for", "jr", "sr",
             "international", "services", "county", "state", "city", "of"}


class RulesError(Exception):
    pass


@dataclass
class Span:
    start: int
    end: int
    type: str
    text: str
    replacement: str = ""
    owner: str = ""


def digits(value):
    return re.sub(r"\D", "", value)


def luhn(number):
    total = 0
    for i, ch in enumerate(reversed(number)):
        d = int(ch) * (2 if i % 2 else 1)
        total += d - 9 if d > 9 else d
    return total % 10 == 0


def iban_ok(value):
    v = re.sub(r"\s", "", value.replace("\u00a0", ""))
    if not 15 <= len(v) <= 34:
        return False
    return int("".join(str(int(c, 36)) for c in v[4:] + v[:4])) % 97 == 1


def literal(value):
    """Whole-word, any case, any spacing, straight or curly quotes. Long numbers match with or without separators."""
    value = value.strip()
    number = digits(value)
    if len(number) >= 7 and re.fullmatch(rf"(?:\d|{DASH}|\s)+", value):
        body = rf"(?:{DASH}|\s)?".join(number)
    else:
        out = []
        for part in re.split(r"\s+", value):
            part = re.escape(part)
            part = re.sub("['\u2018\u2019\u02bc]", "['\u2018\u2019\u02bc]", part)
            part = re.sub('["\u201c\u201d]', '["\u201c\u201d]', part)
            out.append(re.sub(rf"\\-|[\u2010-\u2015]", DASH + r"\\n?", part))
        body = r"\s+".join(out)
    return (NB if re.match(W, value) else "") + body + (NA if re.search(rf"{W}$", value) else "")


def cards(text):
    """Card numbers: 13-19 digits passing the Luhn check, aligned to whole digit groups (same rule as Shadow Shield)."""
    found, near = [], []
    for run in DIGIT_RUN.finditer(text):
        groups = [(run.start() + g.start(), run.start() + g.end(), g.group()) for g in re.finditer(r"\d+", run.group())]
        first = 0
        while first < len(groups):
            number, last = "", -1
            for i in range(first, len(groups)):
                number += groups[i][2]
                if len(number) > 19:
                    break
                if len(number) >= 13 and luhn(number):
                    last = i
            if last < 0:
                first += 1
                continue
            found.append((groups[first][0], groups[last][1]))
            first = last + 1
        if re.fullmatch(rf"(?:\d{{4}}{JOIN}){{3}}\d{{4}}", run.group()) and not any(run.start() <= s < run.end() for s, _ in found):
            near.append(run.span())
    return found, near


def letters(n):
    out = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


@dataclass
class Rules:
    mode: str = "full"
    names: list = field(default_factory=list)      # {name, aliases, as, kind, minor}
    keywords: list = field(default_factory=list)
    matter_codes: list = field(default_factory=list)
    extra: list = field(default_factory=list)      # {text, type}
    keep: list = field(default_factory=list)
    redact_ids: list = field(default_factory=list)
    keep_ids: list = field(default_factory=list)

    @classmethod
    def load(cls, data, mode=None):
        if not isinstance(data, dict):
            raise RulesError("the rules file must hold one JSON object")
        unknown = set(data) - set(cls.__dataclass_fields__)
        if unknown:
            raise RulesError("unknown setting in the rules file: " + ", ".join(sorted(unknown)))
        for key, value in data.items():
            if key != "mode" and not isinstance(value, list):
                raise RulesError(f'"{key}" must be a list')
        r = cls(**data)
        r.mode = mode or r.mode
        if r.mode not in ("full", "court"):
            raise RulesError('mode must be "full" or "court"')
        r.names = [dict(n) if isinstance(n, dict) else {"name": n} for n in r.names]
        r.extra = [dict(e) if isinstance(e, dict) else {"text": e} for e in r.extra]
        for n in r.names:
            bad = set(n) - {"name", "aliases", "as", "kind", "minor"}
            if bad:
                raise RulesError("unknown setting on a name: " + ", ".join(sorted(bad)))
            if n.get("kind", "person") not in ("person", "company"):
                raise RulesError('a name\'s "kind" must be "person" or "company"')
            if not isinstance(n.get("aliases", []), list):
                raise RulesError('"aliases" must be a list')
        texts = ([n.get("name") for n in r.names] + [a for n in r.names for a in n.get("aliases", [])]
                 + r.keywords + [e.get("text") for e in r.extra] + r.keep)
        if any(not isinstance(t, str) or not re.search(W, t) for t in texts):
            raise RulesError("a name, keyword, extra or keep entry is blank")
        if any(not isinstance(c, str) or "#" not in c for c in r.matter_codes):
            raise RulesError('a matter code needs at least one "#" standing for a digit, e.g. "M-####-###"')
        r._assign()
        return r

    def _assign(self):
        used = {n["as"] for n in self.names if n.get("as")}
        count = {"person": 0, "company": 0}
        for n in self.names:
            if self.mode == "court" and n.get("minor"):
                n["as"] = "".join(p[0].upper() + "." for p in re.findall(rf"{W}[\w'\u2019-]*", n["name"]))
                n["restorable"] = False
                continue
            kind = n.get("kind", "person")
            while not n.get("as"):
                label = f"{'Company' if kind == 'company' else 'Person'} {letters(count[kind])}"
                count[kind] += 1
                if label not in used:
                    n["as"] = label
                    used.add(label)
            n["restorable"] = not n["as"].startswith("[")
        labels = [n["as"] for n in self.names if n["restorable"]]
        if len(labels) != len(set(labels)):
            raise RulesError("two names share the same stand-in")


class Engine:
    def __init__(self, rules, values=(), keep=()):
        """values: [(text, type)] already confirmed elsewhere, removed wherever they appear."""
        self.rules = rules
        self.custom = []      # (type, compiled, replacement, owner)
        for n in rules.names:
            forms = sorted([n["name"], *n.get("aliases", [])], key=len, reverse=True)
            self.custom.append(("NAME", rx("|".join(map(literal, forms))), n["as"], n["as"]))
        for e in rules.extra:
            t = re.sub(r"\W+", "_", str(e.get("type") or "OTHER")).upper()
            self.custom.append((t, rx(literal(e["text"])), "", ""))
        for k in sorted(rules.keywords, key=len, reverse=True):
            self.custom.append(("CUSTOM_MATTER", rx(literal(k)), "", ""))
        for c in rules.matter_codes:
            body = "".join(r"\d" if ch == "#" else DASH if ch == "-" else re.escape(ch) for ch in c)
            self.custom.append(("CUSTOM_MATTER", rx(NB + body + NA), "", ""))
        by_type = {}
        for text, kind, repl in values:
            by_type.setdefault((kind, repl), []).append(text)
        for (kind, repl), texts in by_type.items():
            pattern = "|".join(literal(t) for t in sorted(set(texts), key=len, reverse=True))
            self.custom.append((kind, rx(pattern), repl, ""))
        self.keep = [rx(literal(k)) for k in [*rules.keep, *keep]]
        self.parts = []       # leftover pieces of listed names
        for n in rules.names:
            words = {w for form in [n["name"], *n.get("aliases", [])] for w in re.findall(rf"{W}[\w'\u2019-]*", form)}
            words = sorted((w for w in words if len(w) >= 3 and w.lower() not in NAME_STOP), key=len, reverse=True)
            if words:
                forms = [NB + f"(?:{re.escape(w)}|{re.escape(w.upper())})" + NA for w in words]
                self.parts.append((re.compile("|".join(forms)), n["as"]))

    def kept(self, value):
        return any(k.fullmatch(value.strip()) for k in self.keep)

    def replacement(self, kind, value):
        if self.rules.mode == "court" and kind in COURT_TYPES:
            d = digits(value)
            if kind == "SSN":
                return "XXX-XX-" + d[-4:]
            if kind == "TAX_ID":
                return "XXXXX" + d[-4:]
            if kind == "DATE_OF_BIRTH":
                year = re.search(r"\d{4}", value)
                return "XX/XX/" + (year.group() if year else "XX")
            # Five-digit accounts and shorter would be nearly complete with four digits showing.
            return "XXXX" + (d[-4:] if len(d) >= 8 else "")
        return f"[REDACTED:{kind}]"

    def find(self, text):
        """Return (redact, left_in, review): non-overlapping spans, leftmost then longest first."""
        raw = []
        for order, (kind, pattern, repl, owner) in enumerate(self.custom):
            raw += [(m.start(), m.end(), order, kind, repl, owner) for m in pattern.finditer(text)]
        base = len(self.custom)
        hits, near = cards(text)
        raw += [(s, e, base, "CREDIT_CARD", "", "") for s, e in hits]
        for order, (kind, pattern) in enumerate(AUTO, base + 1):
            for m in pattern.finditer(text):
                s, e = m.span("v") if "v" in pattern.groupindex else m.span()
                raw.append((s, e, order, kind, "", ""))
        raw += [(m.start(), m.end(), base, "BANK_ACCOUNT", "", "") for m in IBAN.finditer(text) if iban_ok(m.group())]

        found, left = [], []
        for s, e, order, kind, repl, owner in raw:
            value = text[s:e]
            if e <= s or self.kept(value):
                continue
            automatic = order >= base
            span = Span(s, e, kind, value, repl or self.replacement(kind, value), owner)
            if automatic and self.rules.mode == "court" and kind not in COURT_TYPES:
                left.append((order, span))
            else:
                found.append((order, span))
        found = self._resolve(text, found)
        left = [x for x in self._resolve(text, left) if not self._hits(x, found)]

        review = [(1, Span(s, e, "POSSIBLE_CARD", text[s:e])) for s, e in near]
        for kind, pattern in REVIEW:
            review += [(2, Span(m.start(), m.end(), kind, m.group())) for m in pattern.finditer(text)]
        for pattern, owner in self.parts:
            review += [(0, Span(m.start(), m.end(), "NAME_PART", m.group(), owner, owner)) for m in pattern.finditer(text)]
        review = [(o, r) for o, r in review if not self.kept(r.text) and not self._hits(r, found + left)]
        return found, left, self._resolve(text, review)

    @staticmethod
    def _hits(span, others):
        return any(span.start < o.end and o.start < span.end for o in others)

    def _resolve(self, text, ordered):
        out, cursor = [], 0
        for _, s in sorted(ordered, key=lambda x: (x[1].start, -x[1].end, x[0])):
            if s.end <= cursor:
                continue
            if s.start < cursor:       # overlaps the previous match: still remove the tail
                s = Span(cursor, s.end, s.type, text[cursor:s.end], f"[REDACTED:{s.type}]", s.owner)
            out.append(s)
            cursor = s.end
        return out


def mask(span):
    """A hint a person can recognise without the report repeating the value."""
    if span.type in ("POSSIBLE_CARD", "POSSIBLE_TAX_ID"):
        n = len(digits(span.text))
        return f"{n}-digit number ending {digits(span.text)[-2:]}"
    if span.type == "POSSIBLE_MINOR":
        return "wording that suggests a child"
    if span.type == "NAME_PART":
        return f"part of the name replaced by {span.owner}"
    return re.sub(rf"({W})({W}*)", lambda m: m[1] + "*" * len(m[2]) if not m[0].isdigit() else "*" * len(m[0]), " ".join(span.text.split()))
