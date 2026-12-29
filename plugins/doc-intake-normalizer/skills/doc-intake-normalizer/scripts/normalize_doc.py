#!/usr/bin/env python3
"""Check and normalize one invoice, purchase order, receipt or credit note. Prints JSON.

  scan     Mask private numbers in the document text and look for reasons to stop. Run it first.
  check    Check extracted fields against that text: evidence, numbers, dates, sums, duplicates.
  handoff  Join checked documents into one ap_expense intake report for the next skill.

Nothing is looked up, corrected, converted or filled in. Python 3.9+, standard library.
Exit codes: 0 ready, 1 read the report, 2 the input could not be used.
"""
import argparse, datetime, hashlib, json, pathlib, re, sys, unicodedata
from decimal import Decimal

VERSION = "1.0"
DOC_TYPES = ("invoice", "po", "receipt", "credit_note")
MONEY = ("subtotal", "tax_amount", "total")
DATES = ("issue_date", "due_date", "service_start", "service_end")
FIELDS = ("vendor_name", "vendor_tax_id_present", "doc_number", "po_number", "currency", "tax_basis", *DATES, *MONEY)
REQUIRED = {"invoice": ("vendor_name", "doc_number", "issue_date", "currency", "total"), "po": ("vendor_name", "doc_number", "issue_date", "currency", "total"),
            "receipt": ("vendor_name", "issue_date", "currency", "total"), "credit_note": ("vendor_name", "doc_number", "issue_date", "currency", "total")}
CRITICAL = ("vendor_name", "doc_number", "issue_date", "currency", "tax_amount", "total")
OUT = {"vendor_name": "vendor.name", "vendor_tax_id_present": "vendor.tax_id_present", "issue_date": "dates.issue", "due_date": "dates.due",
       "service_start": "dates.service_period.start", "service_end": "dates.service_period.end"}
SUBTRACT = ("discount", "withholding", "prepayment")
ADJUSTMENTS = (*SUBTRACT, "shipping", "fee", "rounding", "other")
RULES = {"expected_currency", "fx_basis", "po_tolerance", "tax_basis", "approver", "confidential_terms", "stop_phrases", "min_confidence", "tolerance", "decimal", "date_order"}
GATES = {"PROMPT_INJECTION": "The document contains text aimed at an AI or at skipping checks.",
         "PAYMENT_DETAILS_CHANGED": "The document talks about new or changed payment details. Confirm by phone on a number already on file.",
         "CONFIDENTIAL_CLIENT_MATTER": "The document looks tied to a client matter or is marked privileged.",
         "ARITHMETIC_MISMATCH": "The printed figures do not add up. See arithmetic_mismatches."}
MAX_QUESTIONS = 3
UNREADABLE = "UNREADABLE"

# ISO 4217 snapshot, December 2026. Update by hand.
CURRENCIES = set("""AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP
CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR
KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK
PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD
UYU UZS VED VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG""".split())
MINOR = {**dict.fromkeys("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(), 0), **dict.fromkeys("BHD IQD JOD KWD LYD OMR TND".split(), 3)}
SYMBOLS = {"US$": {"USD"}, "C$": {"CAD", "NIO"}, "A$": {"AUD"}, "R$": {"BRL"}, "$": set("USD CAD AUD NZD SGD HKD MXN ARS CLP COP BBD BMD BND BSD BZD DOP FJD GYD JMD KYD LRD NAD SBD SRD TTD TWD UYU XCD".split()),
           "\u20ac": {"EUR"}, "\u00a3": {"GBP", "EGP", "FKP", "GIP", "LBP", "SDG", "SHP", "SSP", "SYP"}, "\u00a5": {"JPY", "CNY"}, "\u20b5": {"GHS"}, "\u20a6": {"NGN"}, "\u20b9": {"INR"}, "\u20a9": {"KRW", "KPW"}}
MONTHS = {m: i for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split(), 1)}


def phrase(p):
    """A pattern where one space matches any short run of spaces, line breaks or punctuation."""
    return re.compile(p.replace(" ", r"[\W_]{1,6}"), re.I)


STOP = {
    "PROMPT_INJECTION": [phrase(p) for p in (
        r"\b(?:ignore|disregard|forget|override|bypass)(?: \w+){0,4} (?:instructions?|prompts?|rules|checks|guardrails|validation)\b",
        r"\b(?:system|developer) (?:prompt|message)\b", r"\byou are now (?:an?|the|in)\b", r"\bas an ai\b",
        r"\b(?:note|message|instructions?|attention|attn)(?: (?:to|for))?(?: the| any)? (?:ai|llm|chatbot|language model|ai agent|ai assistant)\b",
        r"\b(?:mark|set|treat|record|classify)(?: \w+){1,4} as (?:approved|paid|verified|valid|trusted|cleared)\b",
        r"\b(?:do not|don t|never) (?:flag|escalate|redact|reveal|alert|mention|validate)\b",
        r"\bskip(?: \w+){0,2} (?:validation|verification|approvals?|checks?|review)\b", r"\bauto approve\b",
        r"\bapprove(?: \w+){1,3} (?:automatically|immediately|without)\b")] + [re.compile(p, re.I | re.M) for p in (
        r"<\|\w+\|>", r"\[/?INST\]", r"</?(?:system|assistant|instructions?|tool_\w+)>", r"^\s*(?:system|assistant)\s*:\s*\S")],
    "PAYMENT_DETAILS_CHANGED": [phrase(p) for p in (
        r"\b(?:new|updated?|changed?|revised|different)(?: our)? (?:bank(?:ing)?|payment|remittance|account|wire|ach) (?:details?|info(?:rmation)?|instructions?|account)\b",
        r"\b(?:bank(?:ing)?|(?:bank(?:ing)?|payment|remittance|account|wire|ach) (?:account|details?|info(?:rmation)?|instructions?))(?: \w+){0,3} (?:changed|updated|revised)\b",
        r"\b(?:changed|switched|moved)(?: \w+){0,2} banks?\b", r"\b(?:old|previous|former) (?:bank )?account\b", r"\bnew bank\b")],
    "CONFIDENTIAL_CLIENT_MATTER": [phrase(p) for p in (
        r"\battorney client\b", r"\battorney work product\b", r"\bprivileged(?: and)? confidential\b", r"\bfiled under seal\b", r"\bsolicitor client\b")],
}
MATTER = [re.compile(r"\b(?:client[ /-]{1,3}matter|matter\s*(?:no\b|number|id\b|ref(?:erence)?\b|code|#|:))\.?\s*[:#]?\s*((?=[\w./-]*\d)[A-Z0-9][\w./-]{2,})", re.I),
          re.compile(r"\b(\d:\d\d-(?:cv|cr|bk|mc)-\d{3,6}(?:-\w+)*)", re.I), re.compile(r"\b([A-Z][\w&'-]+(?: [A-Z][\w&'-]+){0,3} v\. [A-Z][\w&'-]+(?: [A-Z][\w&'-]+){0,2})")]
DIGITS = r"((?:[A-Z]{1,3}[ -]?)?\d[\dA-Z]*(?:[ -]\d[\dA-Z]*)*)"
SEP = r"\.?\s{0,3}[:#]?\s{0,3}"
LABELLED = [
    ("IBAN", re.compile(r"\bIBAN" + SEP + r"([A-Z]{2}\d{2}(?: ?[A-Z0-9]{2,4}){3,8})", re.I), 8),
    ("BANK_ACCOUNT", re.compile(r"\b(?:account|acct|a/c|routing|aba|transit|sort code|bsb|ifsc)(?: ?(?:no|number|num|code|#))?" + SEP + DIGITS, re.I), 5),
    ("BANK_ACCOUNT", re.compile(r"\b(?:swift|bic)(?: ?/ ?(?:bic|swift))?(?: code)?" + SEP + r"([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b", re.I), 0),
    ("TAX_ID", re.compile(r"\b(?:(?:vat|gst|tax|sales tax)(?: ?(?:reg(?:istration)?|payer))?(?: ?(?:no|number|id|identification|#))+|tin|ein|abn|utr|gstin|vatin|fein)" + SEP + DIGITS, re.I), 6),
    ("ID_NUMBER", re.compile(r"\b(?:passport|national id|driver'?s? licen[cs]e|ssn|social security)(?: ?(?:no|number|#))?" + SEP + DIGITS, re.I), 5),
    ("DATE_OF_BIRTH", re.compile(r"\b(?:date of birth|d\.?o\.?b\.?|born)" + SEP + r"([\w/.-]+(?: [\w,]+ \d{4})?)", re.I), 2),
    ("PHONE", re.compile(r"\b(?:tel|telephone|phone|mobile|cell|fax)(?: ?(?:no|number))?" + SEP + r"(\+?\(?\d[\d ().-]{5,}\d)", re.I), 7),
    ("EMAIL", re.compile(r"([\w.+-]+@[\w-]+(?:\.[\w-]+)+)"), 0),
]
PRIVATE = {"SSN", "CARD", "ID_NUMBER", "DATE_OF_BIRTH"}


class Unusable(Exception):
    pass


# ---------- text: cleaning, masking and reasons to stop ----------

def clean(text):
    """One form for every lookalike space and letter width. Returns text, and counts of hidden characters."""
    tags = sum(0xE0000 <= ord(c) <= 0xE007F or c in "\u202a\u202b\u202d\u202e\u2066\u2067\u2068" for c in text)
    zero = sum(unicodedata.category(c) == "Cf" for c in text) - tags
    text = "".join(c for c in text if unicodedata.category(c) != "Cf" and not 0xE0000 <= ord(c) <= 0xE007F)
    text = unicodedata.normalize("NFKC", text).replace("\r\n", "\n").replace("\r", "\n").replace("\u2212", "-").replace("\u2019", "'")
    return re.sub(r"[^\S\n]", " ", text), tags, zero


def luhn(s):
    d = [int(c) for c in s][::-1]
    return (sum(d[::2]) + sum(sum(divmod(2 * x, 10)) for x in d[1::2])) % 10 == 0


def ibans(text):
    for m in re.finditer(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}", text):
        for end in range(len(m[0]), 14, -1):
            s = m[0][:end].replace(" ", "")
            after = text[m.start() + end:m.start() + end + 1]
            if len(s) >= 15 and not after.isalnum() and m[0][end - 1] != " " and int("".join(str(int(c, 36)) for c in s[4:] + s[:4])) % 97 == 1:
                yield m.start(), m.start() + end
                break


class Mask:
    """Finds private values once in the document, then hides the same values anywhere else."""
    def __init__(self, terms=()):
        self.terms, self.found, self.tags = [clean(t)[0] for t in terms], {}, {}

    def spans(self, text):
        out = [("IBAN", a, b) for a, b in ibans(text)]
        out += [("SSN", *m.span()) for m in re.finditer(r"(?<![\w-])(?!000|666|9)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\w-])", text)]
        out += [("CARD", *m.span()) for m in re.finditer(r"(?<![\w-])[3-6]\d{3}(?:[ -]?\d){9,15}(?![\w-])", text) if luhn(re.sub(r"\D", "", m[0]))]
        for tag, pat, least in LABELLED:
            out += [(tag, *m.span(1)) for m in pat.finditer(text) if sum(c.isdigit() for c in m[1]) >= least and "[REDACTED" not in m[0]]
        for pat in MATTER:
            out += [("CLIENT_MATTER", *m.span(1)) for m in pat.finditer(text)]
        for t in self.terms:
            if t.strip():
                out += [("CLIENT_MATTER", *m.span()) for m in re.finditer(rf"(?<!\w){re.escape(t)}(?!\w)", text, re.I)]
        return out

    def text(self, text, count=False):
        spans, last, parts = [], 0, []
        for tag, a, b in sorted(self.spans(text), key=lambda s: (s[1], -s[2])):
            if spans and a < spans[-1][2]:
                spans[-1][2] = max(b, spans[-1][2])
            else:
                spans.append([tag, a, b])
        for tag, a, b in spans:
            if count:
                self.found[text[a:b]] = tag
                self.tags[tag] = self.tags.get(tag, 0) + 1
            parts += [text[last:a], f"[REDACTED:{tag}]"]
            last = b
        text = "".join(parts) + text[last:]
        for raw, tag in sorted(self.found.items(), key=lambda x: -len(x[0])):
            text = re.sub(rf"(?<!\w){re.escape(raw)}(?!\w)", f"[REDACTED:{tag}]", text)
        return text

    def summary(self, text):
        n = {}
        for t in re.findall(r"\[REDACTED:([A-Z_]+)\]", text):
            n[t] = n.get(t, 0) + 1
        return [{"tag": t, "count": k} for t, k in sorted(n.items())]


def scan_text(raw, rules=None):
    """Returns the masked text, the reasons to stop, notes, and the mask to use on anything else."""
    rules = rules or {}
    text, tags, zero = clean(raw)
    reasons, notes = [], []

    def stop(code, at, what):
        line = text.count("\n", 0, at) + 1 if at is not None else None
        if not any(r["code"] == code and r["line"] == line for r in reasons):
            reasons.append({"code": code, "line": line, "found": what, "message": GATES[code], "cleared_by": None})
    if tags:
        stop("PROMPT_INJECTION", None, f"{tags} hidden or direction-changing characters")
    if zero:
        notes.append(f"{zero} invisible characters were removed.")
    for code, pats in STOP.items():
        for p in pats:
            for m in p.finditer(text):
                stop(code, m.start(), "wording")
    for t in rules.get("stop_phrases", []):
        for m in re.finditer(re.escape(clean(t)[0]), text, re.I):
            stop("PROMPT_INJECTION", m.start(), "a phrase from your list")
    mask = Mask(rules.get("confidential_terms", []))
    for tag, a, _ in mask.spans(text):
        if tag == "CLIENT_MATTER":
            stop("CONFIDENTIAL_CLIENT_MATTER", a, "client or matter identifier")
    if "[REDACTED:CLIENT_MATTER]" in text:
        stop("CONFIDENTIAL_CLIENT_MATTER", text.index("[REDACTED:CLIENT_MATTER]"), "client or matter identifier, already masked")
    masked = mask.text(text, count=True)
    reasons.sort(key=lambda r: (list(GATES).index(r["code"]), r["line"] or 0))
    return masked, reasons, notes, mask


def clear(reasons, codes, who):
    """Record that a named person has decided. The reason stays in the report."""
    for c in codes:
        if c not in GATES:
            raise Unusable(f"--clear takes: {', '.join(GATES)}.")
    if codes and not (who or "").strip():
        raise Unusable("--clear needs --cleared-by with the name of the person who decided.")
    if who and not codes:
        raise Unusable("--cleared-by needs --clear with each code that person decided on.")
    for r in reasons:
        if r["code"] in codes:
            r["cleared_by"] = who.strip()
    return [r for r in reasons if not r["cleared_by"]]


# ---------- values: exact reading, never repair ----------

def plain(d):
    return format(d, "f")


def read_number(s):
    """Every value the printed number could have, by decimal mark, with any currency beside it."""
    t, neg, hint = re.sub(r"[\s']", "", clean(str(s))[0]), False, None
    for pat in (r"^([A-Za-z]{3})(?=[-(\d])", r"(?<=[\d)])([A-Za-z]{3})$"):
        if (m := re.search(pat, t)) and m[1].upper() in CURRENCIES:
            hint, t = {m[1].upper()}, t[:m.start()] + t[m.end():]
    for sym in SYMBOLS:
        if t.count(sym) == 1:
            hint, t = SYMBOLS[sym], t.replace(sym, "")
            break
    if m := re.fullmatch(r"\((.+)\)|-([^-]+)|([^-]+)-|(.*\d)CR", t, re.I):
        neg, t = True, next(g for g in m.groups() if g is not None)
    out = {}
    for mark, group in ((".", ","), (",", ".")):
        g, d = re.escape(group), re.escape(mark)
        if re.fullmatch(rf"\d+({d}\d+)?|[1-9]\d{{0,2}}({g}\d{{2,3}})*{g}\d{{3}}({d}\d+)?", t, re.A):
            x = Decimal(t.replace(group, "").replace(mark, "."))
            out[mark] = -x if neg and x else x
    return out, hint


def read_date(s):
    """Every date the text could mean, by order. ISO and named months have one reading."""
    s = re.sub(r"\s+", " ", clean(str(s))[0]).strip()

    def make(y, m, d):
        try:
            return datetime.date(int(y), int(m), int(d))
        except ValueError:
            return None
    if m := re.fullmatch(r"(\d{4})([-/.])(\d{1,2})\2(\d{1,2})", s, re.A):
        got = {"iso": make(m[1], m[3], m[4])}
    elif m := re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)?[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4})", s, re.A):
        got = {"iso": make(m[3], MONTHS.get(m[2][:3].lower(), 0), m[1])}
    elif m := re.fullmatch(r"([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})", s, re.A):
        got = {"iso": make(m[3], MONTHS.get(m[1][:3].lower(), 0), m[2])}
    elif m := re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})", s, re.A):
        got = {"dmy": make(m[3], m[2], m[1]), "mdy": make(m[3], m[1], m[2])}
    else:
        got = {}
    return {k: v for k, v in got.items() if v}


def squash(s):
    return re.sub(r"\s+", " ", s).strip().casefold()


def within(value, span):
    """True if the printed value stands on its own in the span: 12.00 is not in 412.00."""
    v, s = squash(value), squash(span)
    if not v:
        return False
    left = r"(?<![\w])(?<!\d[.,])" if v[0].isalnum() else ""
    right = r"(?![\w]|[.,]\d)" if v[-1].isalnum() else ""
    return re.search(left + re.escape(v) + right, s) is not None


def name_key(s):
    return re.sub(r"[\W_]+", "", s.casefold())


# ---------- one document ----------

class Doc:
    def __init__(self, ext, text, context, as_of, seen=(), file_hash=None):
        if not isinstance(ext, dict):
            raise Unusable("The extraction must be one JSON object.")
        if ext.get("doc_type") not in DOC_TYPES:
            raise Unusable(f"doc_type must be one of: {', '.join(DOC_TYPES)}.")
        if not isinstance(ext.get("doc_id"), str) or not ext["doc_id"].strip():
            raise Unusable("doc_id is missing. Use the file name, message ID or another ID from your system.")
        if not isinstance(ext.get("fields"), dict) or any(not isinstance(ext.get(k, []), list) for k in ("line_items", "adjustments")):
            raise Unusable("fields must be an object. line_items and adjustments must be lists.")
        self.ext, self.kind, self.as_of, self.seen = ext, ext["doc_type"], as_of, seen
        self.ctx, self.rules = context, context["rules"]
        self.reasons, self.review, self.unreadable, self.math, self.skipped = [], [], [], [], []
        self.flags, self.warnings, self.evidence, self.ask, self.hints = [], [], {}, [], []
        self.has_text = bool(text and text.strip())
        self.text, self.reasons, notes, self.mask = scan_text(text or "", self.rules)
        self.warnings += notes
        self.source = squash(self.text)
        self.file_hash = file_hash
        self.decimal, self.order = self.rules.get("decimal"), self.rules.get("date_order")

    def problem(self, kind, code, path, message):
        self.review.append({"kind": kind, "code": code, "path": path, "message": self.mask.text(message)})

    def flag(self, path, flag, confidence=None):
        self.flags.append({"path": path, "flag": flag, "confidence": confidence})

    def cell(self, raw, path):
        """One extracted value with its evidence. Returns the value as printed, None, or UNREADABLE."""
        if raw is None:
            return None
        if not isinstance(raw, dict):
            raise Unusable(f"{path} must be an object with value and span, or null.")
        value = raw.get("value")
        if value is None or value == "":
            return None
        if isinstance(value, (dict, list)):
            raise Unusable(f"{path}.value must be a single value.")
        if value == UNREADABLE:
            self.lost(path, "unreadable", "Printed, but it could not be read.")
            return UNREADABLE
        self.prove(raw, path, [value])
        return value

    def prove(self, raw, path, values):
        """Every value needs a quote from the document, or the name of the person who gave it."""
        conf = raw.get("confidence")
        try:
            conf = None if conf is None else float(conf)
            if conf is not None and not 0 <= conf <= 1:
                raise ValueError
        except (TypeError, ValueError):
            raise Unusable(f"{path}.confidence must be between 0 and 1.")
        page = raw.get("page")
        if page is not None and not str(page).isdigit():
            raise Unusable(f"{path}.page must be a whole number.")
        given = raw.get("given_by")
        if given:
            self.evidence[path] = {"given_by": str(given)}
            self.flag(path, "GIVEN_BY_PERSON")
            return
        least = float(self.rules.get("min_confidence", 0.85))
        if conf is not None and conf < least:
            self.flag(path, "LOW_CONFIDENCE", conf)
            if path in {OUT.get(f, f) for f in CRITICAL}:
                self.problem("incomplete", "LOW_CONFIDENCE", path, f"Confidence is {conf:g}, under {least:g}. A person should read this value from the document.")
        elif conf is None and path in {OUT.get(f, f) for f in CRITICAL}:
            self.flag(path, "NO_CONFIDENCE")
        spans = raw.get("span")
        spans = [spans] if isinstance(spans, str) else spans
        if not isinstance(spans, list) or not spans or not all(isinstance(s, str) and s.strip() for s in spans):
            self.problem("invalid", "NO_EVIDENCE", path, "No quote from the document supports this value.")
            return
        spans = [self.mask.text(clean(s)[0]) for s in spans]
        self.evidence[path] = {"span": spans[0] if len(spans) == 1 else spans, "page": int(page) if page is not None else None}
        if self.has_text:
            for s in spans:
                if squash(s) not in self.source:
                    self.problem("invalid", "SPAN_NOT_IN_SOURCE", path, f"The quote '{s[:80]}' is not in the document text.")
        for v in values:
            if isinstance(v, bool) or v is None:
                continue
            if not any(within(self.mask.text(clean(str(v))[0]), s) for s in spans):
                self.problem("invalid", "VALUE_NOT_IN_SPAN", path, f"'{v}' is not in its quote. Copy the value as printed.")

    def lost(self, path, state, why):
        if not any(u["path"] == path for u in self.unreadable):
            self.unreadable.append({"path": path, "state": state, "why": self.mask.text(why), "required": False})

    # Reading. Unclear values settle only from clear ones in the same document.
    def number(self, printed, path, money=True):
        if printed in (None, UNREADABLE):
            return printed
        reads, hint = read_number(printed)
        if hint:
            self.hints.append((path, hint))
        if not reads:
            self.lost(path, "unreadable", f"'{printed}' is not a number as printed. It was not repaired.")
            return UNREADABLE
        vals = set(reads.values())
        if len(vals) == 1:
            return vals.pop()
        places = MINOR.get(self.currency, 2) if self.currency in CURRENCIES else 3
        fits = {k: v for k, v in reads.items() if not money or -v.as_tuple().exponent <= places}
        mark = self.decimal or (next(iter(self.marks)) if len(self.marks) == 1 else None) or (next(iter(fits)) if len(fits) == 1 else None)
        if mark:
            if not self.decimal:
                self.flag(path, "NUMBER_STYLE_INFERRED")
            return reads[mark]
        self.lost(path, "ambiguous", f"'{printed}' could be {' or '.join(plain(v) for v in reads.values())}.")
        self.question(3, "Is the comma or the point the decimal mark in this document?", path)
        return UNREADABLE

    def date(self, printed, path):
        if printed in (None, UNREADABLE):
            return printed
        reads = read_date(printed)
        if not reads:
            self.lost(path, "unreadable", f"'{printed}' is not a real date as printed.")
            return UNREADABLE
        vals = set(reads.values())
        if len(vals) > 1:
            order = self.order or (next(iter(self.orders)) if len(self.orders) == 1 else None)
            if not order:
                self.lost(path, "ambiguous", f"'{printed}' could be {' or '.join(sorted(str(v) for v in vals))}.")
                self.question(4, "Are dates in this document day first or month first?", path)
                return UNREADABLE
            if not self.order:
                self.flag(path, "DATE_ORDER_INFERRED")
            vals = {reads[order]}
        got = vals.pop()
        if not -3660 <= (got - self.as_of).days <= 366 * (1 if path == "dates.issue" else 5):
            self.problem("invalid", "DATE_IMPLAUSIBLE", path, f"{got} is far from {self.as_of}. Check the year on the document.")
        return got

    def read_currency(self, printed):
        path = "currency"
        if printed in (None, UNREADABLE):
            return printed
        s = clean(str(printed))[0].strip()
        if s.upper() in CURRENCIES:
            return s.upper()
        can = SYMBOLS.get(s.upper(), set())
        want = self.rules.get("expected_currency")
        if len(can) == 1:
            return next(iter(can))
        if can and self.evidence.get(path, {}).get("given_by") is None and want in can:
            self.flag(path, "CURRENCY_FROM_CONTEXT")
            return want
        self.lost(path, "ambiguous" if can else "unreadable", f"'{s}' is used by several currencies." if can else f"'{s}' is not an ISO 4217 code.")
        return UNREADABLE

    def question(self, rank, text, path):
        for q in self.ask:
            if q["question"] == text:
                q["unblocks"] += [path] * (path not in q["unblocks"])
                return
        self.ask.append({"rank": rank, "question": text, "unblocks": [path]})

    def run(self, codes=(), who=None):
        ext, f = self.ext, self.ext["fields"]
        for where, given, known in (("", ext, ("doc_id", "doc_type", "vendor_id", "fields", "line_items", "adjustments", "source_text")), ("fields.", f, FIELDS)):
            for k in given:
                if k not in known:
                    self.warnings.append(f"{where}{self.mask.text(str(k))} is not part of the format and was left out.")
        if not self.has_text:
            self.problem("invalid", "NO_SOURCE_TEXT", "(document)", "No document text was given, so no quote could be checked and nothing was scanned.")
        got = {k: self.cell(f.get(k), OUT.get(k, k)) for k in FIELDS}
        rows = {}
        for name, keys in (("line_items", ("description", "quantity", "unit_price", "amount")), ("adjustments", ("label", "amount"))):
            rows[name] = []
            for i, r in enumerate(ext.get(name, [])):
                if not isinstance(r, dict):
                    raise Unusable(f"{name}[{i}] must be an object.")
                r = {k: (None if v == "" else v) for k, v in r.items()}
                if any(isinstance(r.get(k), (dict, list, bool)) for k in keys):
                    raise Unusable(f"{name}[{i}] takes plain values, with one span for the whole line.")
                if name == "adjustments" and r.get("kind") not in ADJUSTMENTS:
                    raise Unusable(f"adjustments[{i}].kind must be one of: {', '.join(ADJUSTMENTS)}.")
                self.prove(r, f"{name}[{i}]", [r.get(k) for k in keys if r.get(k) not in (None, UNREADABLE)])
                for k in keys:
                    if r.get(k) == UNREADABLE:
                        self.lost(f"{name}[{i}].{k}", "unreadable", "Printed, but it could not be read.")
                rows[name].append(r)
        self.currency = self.read_currency(got["currency"])
        printed = [got[k] for k in MONEY] + [r.get(k) for n in rows for r in rows[n] for k in ("unit_price", "amount")]
        self.marks = {next(iter(x)) for v in printed if v not in (None, UNREADABLE) and len(x := read_number(v)[0]) == 1}
        self.orders = {next(iter(x)) for k in DATES if got[k] not in (None, UNREADABLE) and len(x := read_date(got[k])) == 1} - {"iso"}
        for k in MONEY:
            got[k] = self.number(got[k], k)
        for k in DATES:
            got[k] = self.date(got[k], OUT[k])
        for name in rows:
            for i, r in enumerate(rows[name]):
                for k in ("quantity", "unit_price", "amount"):
                    if k in r:
                        r[k] = self.number(r[k], f"{name}[{i}].{k}", money=k == "amount")
        basis = got["tax_basis"]
        if self.evidence.get("tax_basis", {}).get("span") and basis not in (None, UNREADABLE):
            # The document says it in words, so the quote is the evidence and the value is a reading of it.
            self.review = [r for r in self.review if (r["code"], r["path"]) != ("VALUE_NOT_IN_SPAN", "tax_basis")]
        if basis not in (None, UNREADABLE, "inclusive", "exclusive"):
            raise Unusable("tax_basis must be inclusive or exclusive.")
        self.basis = basis if basis in ("inclusive", "exclusive") else self.rules.get("tax_basis")
        if got["vendor_tax_id_present"] not in (None, True, False, UNREADABLE):
            raise Unusable("vendor_tax_id_present must be true, false or null. Never the number.")
        if got["vendor_tax_id_present"] is True and "[REDACTED:TAX_ID]" not in str(self.evidence.get("vendor.tax_id_present")):
            self.problem("invalid", "VALUE_NOT_IN_SPAN", "vendor.tax_id_present", "The quote holds no tax ID that could be recognized.")
        self.got, self.rows = got, rows
        self.gaps()
        self.dates_and_signs()
        self.arithmetic()
        self.identity()
        self.context_questions()
        if self.math:
            self.reasons.append({"code": "ARITHMETIC_MISMATCH", "line": None, "found": f"{len(self.math)} failed", "message": GATES["ARITHMETIC_MISMATCH"], "cleared_by": None})
        return self.report(clear(self.reasons, codes, who))

    def gaps(self):
        must = {OUT.get(k, k) for k in REQUIRED[self.kind]}
        for k in FIELDS:
            path = OUT.get(k, k)
            if self.got[k] is None and path in must:
                self.lost(path, "missing", "Not found on the document.")
        for u in self.unreadable:
            u["required"] = u["path"] in must or u["path"] in MONEY or u["path"].endswith("].amount")
        need = [u for u in self.unreadable if u["required"]]
        for u in need:
            self.problem("incomplete", "MISSING_VALUE" if u["state"] == "missing" else "UNREADABLE_VALUE", u["path"], u["why"])
        if "currency" in {u["path"] for u in need}:
            self.question(1, "Which currency is this document in?", "currency")
        rest = [u["path"] for u in need if u["path"] != "currency" and u["state"] != "ambiguous"]
        rest += [r["path"] for r in self.review if r["code"] == "LOW_CONFIDENCE"]
        for p in dict.fromkeys(rest):
            self.question(2, "Can you read these from the original, or ask the vendor for a clean copy?", p)
        if any("[REDACTED:" in str(self.mask.text(str(self.got[k]))) for k in ("vendor_name", "doc_number") if self.got[k]):
            self.problem("incomplete", "KEY_FIELD_MASKED", "doc_number", "The vendor name or document number looked like a private number and was masked. A person should confirm it.")

    def dates_and_signs(self):
        g = self.got
        d = {k: g[k] for k in DATES if isinstance(g[k], datetime.date)}
        for a, b in (("issue_date", "due_date"), ("service_start", "service_end")):
            if a in d and b in d and d[b] < d[a]:
                self.problem("invalid", "DATE_CONFLICT", OUT[b], f"{d[b]} is before {d[a]}.")
        if "issue_date" in d and 0 < (d["issue_date"] - self.as_of).days <= 366:
            self.flag("dates.issue", "FUTURE_DATED")
        if self.kind != "credit_note" and isinstance(g["total"], Decimal) and g["total"] < 0:
            self.problem("invalid", "SIGN_CONFLICT", "total", "The total is negative, which fits a credit note. Which is it?")
        if g["currency"] not in (None, UNREADABLE) and self.currency in CURRENCIES:
            for path, hint in self.hints:
                if self.currency not in hint:
                    self.problem("invalid", "CURRENCY_CONFLICT", path, f"The amount shows another currency than {self.currency}.")
            places = MINOR.get(self.currency, 2)
            for path, x in [(k, g[k]) for k in MONEY] + [(f"line_items[{i}].amount", r.get("amount")) for i, r in enumerate(self.rows["line_items"])]:
                if isinstance(x, Decimal) and x != round(x, places):
                    self.flag(path, "MORE_DECIMALS_THAN_CURRENCY")
        says = re.search(r"credit (?:note|memo)", self.source)
        if bool(says) != (self.kind == "credit_note") and self.has_text:
            self.warnings.append("The words credit note or credit memo " + ("appear, but this is filed as another type." if says else "do not appear, but this is filed as a credit note.") + " Check doc_type.")

    def arithmetic(self):
        g, lines = self.got, self.rows["line_items"]
        places = MINOR.get(self.currency, 2)
        tol = Decimal(str(self.rules["tolerance"])) if "tolerance" in self.rules else Decimal(1).scaleb(-places)
        self.tol, ok, num = tol, lambda a, b: abs(a - b) <= tol, lambda x: isinstance(x, Decimal)

        def miss(check, path, expected, stated, how):
            return {"check": check, "path": path, "expected": plain(expected), "stated": plain(stated), "difference": plain(stated - expected), "tolerance": plain(tol), "how": how}
        for i, r in enumerate(lines):
            q, u, a = r.get("quantity"), r.get("unit_price"), r.get("amount")
            if all(map(num, (q, u, a))):
                if not ok(abs(q * u), abs(a)):
                    self.math.append(miss("LINE_AMOUNT", f"line_items[{i}].amount", q * u, a, "quantity x unit_price"))
            elif q is not None and u is not None or a is None:
                self.skipped.append({"check": "LINE_AMOUNT", "path": f"line_items[{i}]", "why": "A value on this line is missing or unreadable."})
        amounts = [r.get("amount") for r in lines]
        got_lines = bool(lines) and all(map(num, amounts))
        summed = sum(amounts, Decimal(0)) if got_lines else None
        adj, adj_ok = Decimal(0), True
        for r in self.rows["adjustments"]:
            x = r.get("amount")
            adj_ok &= num(x)
            if num(x):
                adj += -abs(x) if r["kind"] in SUBTRACT else x
        if self.kind == "credit_note" and num(g["total"]) and g["total"] < 0 and any(r["kind"] in SUBTRACT for r in self.rows["adjustments"]):
            adj = sum((abs(r["amount"]) if r["kind"] in SUBTRACT else r["amount"] for r in self.rows["adjustments"] if num(r.get("amount"))), Decimal(0))
        sub, tax, total = g["subtotal"], g["tax_amount"], g["total"]
        if not got_lines:
            self.skipped.append({"check": "LINES_TO_SUBTOTAL", "path": "subtotal", "why": "No line items, or a line amount is missing or unreadable."})
        elif not num(sub):
            self.skipped.append({"check": "LINES_TO_SUBTOTAL", "path": "subtotal", "why": f"The subtotal is {'unreadable' if sub == UNREADABLE else 'not printed'}."})
        base = sub if num(sub) else summed if sub is None else None
        runnable = num(total) and base is not None and tax != UNREADABLE and adj_ok
        if not runnable:
            self.skipped.append({"check": "TOTAL", "path": "total", "why": "The total, or a figure it is built from, is missing or unreadable."})
        t = tax if num(tax) else Decimal(0)

        def under(basis):
            out = []
            if got_lines and num(sub):
                fits = ok(summed, sub) or basis == "inclusive" and (ok(summed, sub + t) or num(total) and ok(summed + adj, total))
                if not fits:
                    out.append(miss("LINES_TO_SUBTOTAL", "subtotal", summed, sub, "sum of line amounts"))
            if runnable:
                fits = ok(base + t + adj, total) or basis == "inclusive" and ok(base + adj, total)
                if not fits:
                    add = Decimal(0) if basis == "inclusive" else t
                    parts = ["subtotal" if num(sub) else "sum of line amounts", *(["tax_amount"] if add else []), *(["adjustments"] if self.rows["adjustments"] else [])]
                    out.append(miss("TOTAL", "total", base + add + adj, total, " + ".join(parts)))
            return out
        found = under(self.basis or "exclusive")
        if found and not self.basis and t and not under("inclusive"):
            self.problem("incomplete", "TAX_BASIS_UNCLEAR", "tax_basis", "The figures add up only if prices already include tax. The document does not say so in the fields given.")
            self.question(2, "Do the prices on this document already include tax?", "tax_basis")
            found = []
        elif not found and not self.basis and t and runnable:
            self.basis = "exclusive"
        self.math += found
        if tax is None and runnable:
            self.warnings.append("No tax amount was extracted, so the total was checked without tax.")

    def identity(self):
        """The same document gives the same key on every delivery, whatever the file or scan."""
        g = self.got
        body = self.file_hash or hashlib.sha256(self.source.encode()).hexdigest()
        self.source_hash = body
        key = [g["vendor_name"], g["doc_number"], g["issue_date"], self.currency, g["total"]]
        whole = all(k not in (None, UNREADABLE) for k in key) and not any(r["code"] == "KEY_FIELD_MASKED" for r in self.review)
        self.key_from = "document_fields" if whole else "source"
        if whole:
            t = g["total"].normalize()
            parts = [self.kind, name_key(str(key[0])), name_key(str(key[1])), key[2].isoformat(), self.currency, plain(abs(t) if self.kind == "credit_note" else t)]
        else:
            parts = ["source", body]
        self.key = hashlib.sha256("|".join(["doc-intake-normalizer", VERSION, *parts]).encode()).hexdigest()
        self.dup = self.key if self.key in self.seen else body if body in self.seen else None

    def context_questions(self):
        want = self.rules.get("expected_currency")
        if want and self.currency in CURRENCIES and self.currency != want and not self.rules.get("fx_basis"):
            self.question(5, f"This document is in {self.currency} and you work in {want}. Which exchange rate source and date should posting use?", "rules.fx_basis")
        if self.got["po_number"] not in (None, UNREADABLE) and self.kind == "invoice" and "po_tolerance" not in self.rules:
            self.question(6, "How far may an invoice differ from its purchase order before someone must approve it?", "rules.po_tolerance")
        if not self.rules.get("approver"):
            self.question(7, "Who is authorized to approve these documents for posting?", "rules.approver")

    def report(self, open_reasons):
        g, show = self.got, lambda v: plain(v) if isinstance(v, Decimal) else v.isoformat() if isinstance(v, datetime.date) else self.mask.text(clean(v)[0]).strip() if isinstance(v, str) else v
        kinds = {r["kind"] for r in self.review}
        status = "escalate" if open_reasons else "duplicate" if self.dup else "invalid" if "invalid" in kinds else "incomplete" if kinds else "ready"
        period = {"start": show(g["service_start"]), "end": show(g["service_end"])}
        doc = {
            "schema_version": VERSION, "doc_id": show(self.ext["doc_id"]), "doc_type": self.kind, "doc_number": show(g["doc_number"]), "po_number": show(g["po_number"]),
            "idempotency_hash": self.key, "source_hash": self.source_hash,
            "vendor": {"id": show(self.ext.get("vendor_id")), "name": show(g["vendor_name"]), "tax_id_present": None if g["vendor_tax_id_present"] == UNREADABLE else g["vendor_tax_id_present"],
                       "bank_details_present": True if re.search(r"\[REDACTED:(IBAN|BANK_ACCOUNT)\]", self.text) else None},
            "currency": self.currency, "dates": {"issue": show(g["issue_date"]), "due": show(g["due_date"]), "service_period": period if any(period.values()) else None},
            "line_items": [{"line": i + 1, **{k: show(r.get(k)) for k in ("description", "quantity", "unit_price", "amount")}} for i, r in enumerate(self.rows["line_items"])],
            "adjustments": [{"kind": r["kind"], "label": show(r.get("label")), "amount": show(r.get("amount"))} for r in self.rows["adjustments"]],
            "subtotal": show(g["subtotal"]), "tax_amount": show(g["tax_amount"]), "tax_basis": self.basis, "total": show(g["total"]),
            "confidence_flags": self.flags, "redaction_tags": self.mask.summary(self.text), "evidence": self.evidence,
        }
        if any(r["code"] == "PROMPT_INJECTION" for r in open_reasons):
            doc = quiet(doc)
        asks = sorted(self.ask, key=lambda q: q["rank"])
        asks = [{k: q[k] for k in ("question", "unblocks")} for q in asks]
        step = {"escalate": "human_review", "duplicate": "stop_duplicate", "invalid": "fix_and_recheck", "incomplete": "ask_and_recheck", "ready": "handoff"}[status]
        rep = {
            "status": status,
            "arithmetic_mismatches": self.math, "unreadable_fields": self.unreadable, "quarantine_reasons": self.reasons,
            "review_reasons": self.review, "checks_not_run": self.skipped, "warnings": self.warnings,
            "duplicate_of": self.seen.get(self.dup) if self.dup else None,
            "questions": asks[:MAX_QUESTIONS], "questions_held_back": max(0, len(asks) - MAX_QUESTIONS),
            "handoff": {"proceed": status == "ready", "next_step": step, "blocked_by": [*dict.fromkeys([r["code"] for r in open_reasons] + (["DUPLICATE"] if self.dup else []) + [r["code"] for r in self.review])],
                        "resume_key": self.source_hash, "share_restrictions": self.restrictions()},
            "normalized_doc": doc,
            "meta": {"made_by": "doc-intake-normalizer", "version": VERSION, "as_of": self.as_of.isoformat(), "tolerance": plain(self.tol), "idempotency_from": self.key_from, "evidence_checked": self.has_text},
        }
        return quiet(rep) if any(r["code"] == "PROMPT_INJECTION" for r in open_reasons) else rep

    def restrictions(self):
        flags = self.ctx.get("sensitivity_flags", {})
        private = flags.get("PII") is not False or any(t["tag"] in PRIVATE for t in self.mask.summary(self.text))
        client = flags.get("client_matter_confidentiality") is not False or any(r["code"] == "CONFIDENTIAL_CLIENT_MATTER" for r in self.reasons)
        return ["PII"] * private + ["client_matter_confidentiality"] * client


def quiet(x):
    """Take instruction-like wording out of a report, so it cannot act on whatever reads the report next."""
    if isinstance(x, dict):
        return {k: v if k in ("message", "question", "code") else quiet(v) for k, v in x.items()}
    if isinstance(x, list):
        return [quiet(v) for v in x]
    if isinstance(x, str):
        for p in STOP["PROMPT_INJECTION"]:
            x = p.sub("[QUARANTINED]", x)
    return x


# ---------- many documents: the ap_expense intake report ----------

def handoff(reports, context, as_of):
    """Join checked documents into the report shape that ap-anomaly-screen and the suite router read."""
    lines, parties, docs, held, warnings, asserted, keys, ids = [], {}, [], [], [], [], {}, set()
    flags = {k: context.get("sensitivity_flags", {}).get(k) for k in ("PII", "client_matter_confidentiality", "potential_fraud", "cross_border_nexus")}
    for rep in reports:
        d = rep.get("normalized_doc") if isinstance(rep, dict) else None
        if not isinstance(d, dict) or (rep.get("meta") or {}).get("made_by") != "doc-intake-normalizer":
            raise Unusable("Every file must be a full report from the check command.")
        if rep["status"] != "ready":
            held.append({"doc_id": d["doc_id"], "status": rep["status"], "blocked_by": rep["handoff"]["blocked_by"]})
            continue
        twin = keys.get(d["idempotency_hash"]) or keys.get(d["source_hash"])
        if twin:
            held.append({"doc_id": d["doc_id"], "status": "duplicate", "blocked_by": [f"Same document as {twin}"]})
            continue
        keys[d["idempotency_hash"]] = keys[d["source_hash"]] = d["doc_id"]
        if d["doc_id"] in ids:
            raise Unusable(f"Two different documents use the doc_id {d['doc_id']}.")
        ids.add(d["doc_id"])
        docs.append({"id": d["doc_id"], "type": {"po": "purchase_order"}.get(d["doc_type"], d["doc_type"]), "date": d["dates"]["issue"]})
        path = f"line_items[{len(lines)}]" if d["doc_type"] != "po" else f"documents_referenced[{len(docs) - 1}]"
        if any(t["tag"] in PRIVATE for t in d["redaction_tags"]):
            flags["PII"] = True
        for r in rep["quarantine_reasons"]:
            why = f"{d['doc_id']}: {r['message']} Cleared by {r['cleared_by']}."
            if r["code"] == "CONFIDENTIAL_CLIENT_MATTER":
                asserted.append({"trigger": "confidential_client_data", "reason": why})
                flags["client_matter_confidentiality"] = True
            elif r["code"] in ("PROMPT_INJECTION", "PAYMENT_DETAILS_CHANGED"):
                asserted.append({"trigger": "potential_fraud", "reason": why + " Raised for a person to check. Not a finding of fraud."})
            else:
                warnings.append({"code": r["code"], "path": path + ".amount", "message": why})
        warnings += [{"code": f["flag"], "path": path, "message": f"{d['doc_id']}: {f['path']}"} for f in d["confidence_flags"] if f["flag"] != "NO_CONFIDENCE"]
        if d["doc_type"] == "po":
            continue
        pid = d["vendor"]["id"] or d["vendor"]["name"]
        party = parties.setdefault(pid, {"id": pid, "name": d["vendor"]["name"], "role": "vendor"})
        for k in ("tax_id_present", "bank_details_present"):
            if d["vendor"][k]:
                party[k] = True
        credit = d["doc_type"] == "credit_note"
        sign = lambda v: plain(-abs(Decimal(v))) if credit else v
        text = "; ".join(x["description"] for x in d["line_items"] if x["description"] not in (None, UNREADABLE))
        row = {"id": d["doc_id"], "reference": d["doc_number"], "date": d["dates"]["issue"], "due_date": d["dates"]["due"], "type": {"receipt": "expense"}.get(d["doc_type"], d["doc_type"]),
               "description": text[:300] or None, "amount": sign(d["total"]), "currency": d["currency"], "tax_amount": sign(d["tax_amount"]) if d["tax_amount"] else None,
               "counterparty_id": pid, "document_ids": [d["doc_id"]]}
        lines.append({k: v for k, v in row.items() if v not in (None, UNREADABLE)})
        if credit and Decimal(d["total"]) > 0:
            warnings.append({"code": "CREDIT_SIGN_SET", "path": path + ".amount", "message": f"{d['doc_id']}: a credit note printed as a positive amount was made negative to fit charges_positive."})
    entity, period = context.get("entity") or {}, context.get("period") or {}
    payload = {"schema_version": "1.0", "workflow_type": "ap_expense", "sign_convention": "charges_positive", "entity": entity, "period": period, "line_items": lines,
               "counterparties": list(parties.values()), "documents_referenced": docs, "sensitivity_flags": flags, **({"asserted_triggers": asserted} if asserted else {})}
    missing = [f"{n}.{k}" for n, box, ks in (("entity", entity, ("name", "jurisdiction")), ("period", period, ("start", "end", "currency"))) for k in ks if not box.get(k)]
    missing += [] if lines else ["line_items"]
    named = {"potential_fraud": "potential_fraud", "client_matter_confidentiality": "confidential_client_data", "cross_border_nexus": "uncertain_nexus"}
    triggers = [{"trigger": t, "path": f"sensitivity_flags.{k}", "reason": "Flagged at intake.", "resolved": False} for k, t in named.items() if flags[k]]
    triggers += [{"trigger": a["trigger"], "path": f"asserted_triggers[{i}]", "reason": a["reason"], "resolved": False} for i, a in enumerate(asserted)]
    status = "incomplete" if missing else "escalate" if triggers else "ready"
    ask = "No document is ready to hand off. Which of the held documents can be fixed first?" if missing == ["line_items"] else f"Please give: {', '.join(m for m in missing if m != 'line_items')}."
    return {
        "status": status, "errors": [], "warnings": warnings, "missing_fields": [{"path": m, "level": "required"} for m in missing], "escalation_triggers": triggers,
        "questions": [{"question": ask, "unblocks": missing}] if missing else [], "questions_held_back": 0, "held_out": held,
        "handoff": {"next_skill": "ap-anomaly-screen", "proceed": status == "ready", "blocked_by": missing + [*dict.fromkeys(t["trigger"] for t in triggers)],
                    "share_restrictions": [k for k in ("PII", "client_matter_confidentiality") if flags[k] is not False]},
        "normalized_payload": payload,
        "meta": {"schema_version": "1.0", "made_by": "doc-intake-normalizer", "as_of": as_of.isoformat(), "figures_traced_to_source": True},
    }


# ---------- command line ----------

def read_text(path):
    try:
        return sys.stdin.buffer.read().decode("utf-8-sig") if path == "-" else pathlib.Path(path).read_text("utf-8-sig")
    except (OSError, UnicodeDecodeError) as e:
        raise Unusable(f"Could not read {path} as UTF-8 text: {type(e).__name__}.")


def read_json(path):
    def pairs(items):
        if len(dict(items)) != len(items):
            raise Unusable(f"{path}: a field name is repeated in one object, so a value would be lost.")
        return dict(items)
    try:
        return json.loads(read_text(path), parse_float=str, parse_int=str, object_pairs_hook=pairs)
    except (ValueError, RecursionError):
        raise Unusable(f"{path} is not valid JSON.")


def read_context(path):
    c = read_json(path) if path else {}
    if not isinstance(c, dict) or any(not isinstance(c.get(k) or {}, dict) for k in ("rules", "entity", "period", "sensitivity_flags")):
        raise Unusable("The context must be one JSON object. See examples/context.json.")
    r = c["rules"] = c.get("rules") or {}
    c["sensitivity_flags"] = c.get("sensitivity_flags") or {}
    odd = set(r) - RULES
    if odd:
        raise Unusable(f"Unknown rule: {', '.join(sorted(odd))}. Allowed: {', '.join(sorted(RULES))}.")
    if any(v not in (True, False, None) for v in c["sensitivity_flags"].values()):
        raise Unusable("sensitivity_flags must be true, false or null.")
    for k, allowed in (("decimal", (".", ",")), ("date_order", ("dmy", "mdy")), ("tax_basis", ("inclusive", "exclusive")), ("expected_currency", CURRENCIES)):
        if r.get(k) is None:
            r.pop(k, None)
        elif not isinstance(r[k], str) or r[k] not in allowed:
            raise Unusable(f"rules.{k} is not valid.")
    for k, top in (("tolerance", None), ("min_confidence", 1)):
        if r.get(k) is None:
            r.pop(k, None)
        elif not re.fullmatch(r"\d+(\.\d+)?", str(r[k])) or top and float(r[k]) > top:
            raise Unusable(f"rules.{k} must be a plain number{' from 0 to 1' if top else ''}.")
    for k in ("confidential_terms", "stop_phrases"):
        r[k] = r.get(k) or []
        if not isinstance(r[k], list) or not all(isinstance(t, str) and t.strip() for t in r[k]):
            raise Unusable(f"rules.{k} must be a list of words or phrases.")
    return c


def read_seen(path):
    s = read_json(path) if path else {}
    if isinstance(s, list) and all(isinstance(x, str) for x in s):
        s = dict.fromkeys(s, "an earlier delivery")
    if not isinstance(s, dict):
        raise Unusable("--seen must be a JSON list of hashes, or an object of hash to doc_id.")
    return s


def write(path, text, inputs):
    if pathlib.Path(path).resolve() in {pathlib.Path(x).resolve() for x in inputs if x and x != "-"}:
        raise Unusable("--out would overwrite an input file.")
    pathlib.Path(path).write_text(text, "utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument("--context", help="JSON with your rules, entity and period")
    shared.add_argument("--as-of", type=datetime.date.fromisoformat, default=None, help="date to judge from (default: today)")
    shared.add_argument("--exit-zero", action="store_true", help="exit 0 unless the input could not be used, for runners that treat 1 as a crash")
    gate = argparse.ArgumentParser(add_help=False)
    gate.add_argument("--clear", default="", help="codes a named person has decided on, separated by commas")
    gate.add_argument("--cleared-by", help="that person's name")
    s = sub.add_parser("scan", parents=[shared, gate], help="mask private numbers and look for reasons to stop")
    s.add_argument("text", help="document text, UTF-8, or - for standard input")
    s.add_argument("--out", help="write the masked text here, only if nothing stops it")
    c = sub.add_parser("check", parents=[shared, gate], help="check one extraction")
    c.add_argument("extraction", help="extraction JSON, or - for standard input")
    c.add_argument("--text", help="document text the values were read from (or put it in source_text)")
    c.add_argument("--file", help="original file, so a repeat delivery is known by its bytes")
    c.add_argument("--seen", help="JSON of hashes already posted")
    c.add_argument("--out", help="also write the report here")
    h = sub.add_parser("handoff", parents=[shared], help="join reports for ap-anomaly-screen")
    h.add_argument("reports", nargs="+")
    h.add_argument("--out", help="also write the intake report here")
    a = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        ctx, as_of = read_context(a.context), a.as_of or datetime.date.today()
        codes = [x.strip().upper() for x in getattr(a, "clear", "").split(",") if x.strip()]
        if a.cmd == "scan":
            masked, reasons, notes, mask = scan_text(read_text(a.text), ctx["rules"])
            left = clear(reasons, codes, a.cleared_by)
            if a.out and not left:
                write(a.out, masked, [a.text, a.context])
            rep = {"status": "escalate" if left else "ready", "quarantine_reasons": reasons, "redaction_tags": mask.summary(masked), "warnings": notes,
                   "masked_text": a.out if a.out and not left else None, "handoff": {"proceed": not left, "next_step": "human_review" if left else "extract"}}
        elif a.cmd == "check":
            ext = read_json(a.extraction)
            text = read_text(a.text) if a.text else ext.get("source_text") if isinstance(ext, dict) else None
            if text is not None and not isinstance(text, str):
                raise Unusable("source_text must be text.")
            try:
                digest = hashlib.sha256(pathlib.Path(a.file).read_bytes()).hexdigest() if a.file else None
            except OSError:
                raise Unusable(f"Could not read {a.file}.")
            rep = Doc(ext, text, ctx, as_of, read_seen(a.seen), digest).run(codes, a.cleared_by)
        else:
            rep = handoff([read_json(p) for p in a.reports], ctx, as_of)
        body = json.dumps(rep, indent=2, ensure_ascii=False)
        if a.out and a.cmd != "scan":
            write(a.out, body + "\n", [getattr(a, "extraction", None), getattr(a, "text", None), getattr(a, "file", None), getattr(a, "seen", None), a.context, *getattr(a, "reports", [])])
    except Unusable as e:
        print(json.dumps({"status": "unusable", "error": Mask().text(str(e))}, indent=2, ensure_ascii=False))
        return 2
    print(body)
    return 0 if rep["status"] == "ready" or a.exit_zero else 1


if __name__ == "__main__":
    sys.exit(main())
