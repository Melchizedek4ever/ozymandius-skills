#!/usr/bin/env python3
"""Checks a draft for a Geo bounty before it is submitted. Never submits anything and never asks for a key.

python3 check.py draft.json --bounty bounty.json --out report.html
python3 check.py draft.csv --offline

It opens the source pages named in the draft, unless --offline is given.
"""
import argparse, csv, datetime, difflib, html, io, ipaddress, json, pathlib, re, socket, sys, threading, unicodedata, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

SMALL = set("a an and at by de for from in into is la le of on or the to with".split())
FILLER = re.compile(r"^(tbd|tba|todo|n/?a|none|null|unknown|placeholder|lorem ipsum.*|example|xxx+|\?+|-+|\.+)$", re.I)
MAX_PAGES, MAX_BYTES = 200, 8_000_000


def norm(text):
    text = "".join(c for c in unicodedata.normalize("NFKD", str(text)).casefold() if not unicodedata.combining(c))
    return " ".join("".join(c if unicodedata.category(c)[0] in "LN" else " " for c in text.replace("'", "").replace("’", "")).split())


def load(path):
    path = pathlib.Path(path)
    if path.suffix.lower() != ".csv":
        data = json.loads(path.read_text("utf-8-sig"))
        return data["items"] if isinstance(data, dict) else data
    items = []
    for row in csv.DictReader(io.StringIO(path.read_text("utf-8-sig"))):
        row = {(k or "").strip(): (v or "").strip() for k, v in row.items() if isinstance(v, str)}
        low = {k.lower(): k for k in row}
        take = lambda *names: next((row.pop(low[n]) for n in names if n in low and low[n] in row), "")
        items.append({"name": take("name"), "sources": take("sources", "source", "source url").split(), "aliases": [x.strip() for x in take("aliases", "alias").split("|") if x.strip()], "photo": take("photo"), "properties": row})
    return items


# --- reading source pages ---

def public(url):
    """Only ordinary public web pages: a draft must not be able to point this at the local network."""
    part = urllib.parse.urlsplit(url)
    if part.scheme not in ("http", "https") or not part.hostname:
        raise ValueError("not a web address")
    for info in socket.getaddrinfo(part.hostname, part.port or 443, type=socket.SOCK_STREAM):
        if not ipaddress.ip_address(info[4][0].split("%")[0]).is_global:
            raise ValueError("not a public web address")
    return url


class Redirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        public(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def page_text(body, kind):
    if "pdf" in kind or body[:5] == b"%PDF-":
        try:
            import logging
            from pypdf import PdfReader
            logging.getLogger("pypdf").setLevel(logging.CRITICAL)
        except ImportError:
            raise ValueError("a PDF, and the pypdf package is not installed")
        try:
            return " ".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(body)).pages[:300])
        except Exception:
            raise ValueError("a PDF that could not be read")
    charset = re.search(r"charset=[\"']?([\w-]+)", kind) or re.search(rb"<meta[^>]+charset=[\"']?([\w-]+)", body[:3000], re.I)
    name = charset[1] if charset else "utf-8"
    try:
        text = body.decode(name if isinstance(name, str) else name.decode(), "replace")
    except LookupError:
        text = body.decode("utf-8", "replace")
    if "json" in kind or "text/plain" in kind or "csv" in kind:
        return text
    text = re.sub(r"<(script|style|noscript|template)\b.*?</\1\s*>|<!--.*?-->", " ", text, flags=re.S | re.I)
    return html.unescape(re.sub(r"<[^>]+>", " ", text))


def read_page(url):
    """(normalised text, problem). Exactly one of them is empty."""
    try:
        opener = urllib.request.build_opener(Redirects)
        with opener.open(urllib.request.Request(public(url), headers={"User-Agent": "Mozilla/5.0 (compatible; geo-bounty-helper/1.0)", "Accept-Language": "en"}), timeout=25) as r:
            body, kind = r.read(MAX_BYTES), (r.headers.get("Content-Type") or "").lower()
        if kind.startswith(("image/", "video/", "audio/")):
            return "", "an image, video or sound file"
        text = norm(page_text(body, kind))
        return (text, "") if len(text) >= 200 else ("", "almost no readable text, so it may need a browser or a login")
    except urllib.error.HTTPError as err:
        return "", f"the site answered {err.code}"
    except ValueError as err:
        return "", str(err)
    except Exception as err:
        return "", f"it did not open ({type(err).__name__})"


def read_all(urls, reader=read_page):
    """A few sites at a time, and one page at a time from each site."""
    locks = {}
    for u in urls:
        locks.setdefault(urllib.parse.urlsplit(u).netloc, threading.Lock())

    def one(u):
        with locks[urllib.parse.urlsplit(u).netloc]:
            return u, reader(u)
    with ThreadPoolExecutor(6) as pool:
        return dict(pool.map(one, urls))


# --- checks ---

def mention(name, aliases, text):
    """('named' | 'parts' | 'absent', words of the name that are not on the page)."""
    padded = f" {text} "
    for n in [name, re.sub(r"\([^)]*\)", " ", name), *aliases]:
        n = norm(n)
        spaced = re.search(r"[a-z0-9\u0370-\u05ff\u0900-\u0d7f]", n)
        if n and (f" {n} " in padded if spaced else n.replace(" ", "") in text.replace(" ", "")):
            return "named", []
    words = list(dict.fromkeys(w for w in norm(name).split() if w not in SMALL))
    have = set(text.split())
    missing = [w for w in words if w not in have]
    return ("parts" if words and len(missing) <= len(words) / 2 else "absent"), missing


def value_seen(kind, value, text):
    """True, False, or None when this kind of value cannot be looked for."""
    value = str(value).strip()
    if kind == "date":
        return value[:4] in text.split()
    if kind in ("integer", "decimal"):
        digits = value.replace(",", "").lstrip("-")
        if len(digits) < 2:
            return None
        forms = {norm(digits), norm(digits.rstrip("0").rstrip(".")) if "." in digits else norm(digits)}
        if digits.split(".")[0].isdigit():
            whole, _, rest = digits.partition(".")
            forms.add(norm(f"{int(whole):,}" + (f".{rest}" if rest else "")))
        return any(f" {f} " in f" {text} " for f in forms)
    return None


def bad_format(kind, value):
    v = str(value).strip()
    if kind == "integer":
        return None if re.fullmatch(r"-?\d+", v) else "should be a whole number with no commas or units"
    if kind in ("decimal", "number"):
        return None if re.fullmatch(r"-?\d+(\.\d+)?", v) else "should be a number with no commas or units"
    if kind == "date":
        ok = re.fullmatch(r"\d{4}(-\d{2}){0,2}", v)
        try:
            datetime.date.fromisoformat((v + "-01-01")[:10]) if ok else None
        except ValueError:
            ok = None
        return None if ok else "should look like 2026, 2026-12 or 2026-12-27"
    if kind == "boolean":
        return None if v.lower() in ("true", "false") else "should be true or false"
    if kind == "url":
        return None if re.match(r"https?://\S+$", v) else "should be a full web address"
    if kind == "point":
        try:
            a, b = (value["lat"], value["lon"]) if isinstance(value, dict) else v.split(",")
            return None if abs(float(a)) <= 90 and abs(float(b)) <= 180 else "is outside the possible range"
        except (KeyError, TypeError, ValueError):
            return "should be latitude, longitude"
    return None


def run(items, need=None, reader=read_page, offline=False):
    need, notes = need or {}, []
    if not items:
        raise ValueError("The draft has no items.")
    required = [p for p in need.get("requiredProperties") or [] if p.get("required", True)]
    for p in required:
        if p.get("resolutionStatus") == "unresolved":
            notes.append(f"Geo has not matched the required field “{p['name']}” to its schema. Check the brief, or ask Geo, before relying on it.")
    if need.get("minEntities") and len(items) < need["minEntities"]:
        notes.append(f"The bounty asks for at least {need['minEntities']} items. This draft has {len(items)}.")
    if not need:
        notes.append("No bounty file was given, so required fields were not checked.")

    urls = list(dict.fromkeys(u for it in items for u in it.get("sources") or []))
    if len(urls) > MAX_PAGES:
        notes.append(f"Only the first {MAX_PAGES} of {len(urls)} sources were opened.")
    pages = {} if offline else read_all(urls[:MAX_PAGES], reader)
    if offline:
        notes.append("Source pages were not opened.")

    names, rows = [norm(it.get("name") or "") for it in items], []
    for i, it in enumerate(items):
        fix, look, name = [], [], str(it.get("name") or "").strip()
        props = {norm(k): (k, v) for k, v in (it.get("properties") or {}).items()}
        if not name or FILLER.match(name):
            fix.append("The name is missing.")
        for j in range(i):
            if names[i] and names[i] == names[j]:
                fix.append(f"Same name as item {j + 1}.")
            elif min(len(names[i]), len(names[j])) >= 8 and not re.search(r"\d", names[i] + names[j]) and difflib.SequenceMatcher(None, names[i], names[j]).ratio() >= 0.92:
                look.append(f"Very close to item {j + 1}, “{items[j]['name']}”. Check they are different things.")
        sources = it.get("sources") or []
        kinds = {}
        for p in required:
            key = norm(p["name"])
            kinds[key] = (p.get("valueType") or "").lower()
            covered = (key == "name" and name) or (key in ("source url", "source page url", "sources") and sources)
            if not covered and props.get(key, ("", ""))[1] in (None, "", [], {}) or not covered and not str(props[key][1]).strip():
                fix.append(f"“{p['name']}” is missing.")
        for key, (label, value) in props.items():
            if value in (None, "", [], {}):
                continue
            if FILLER.match(str(value).strip()):
                fix.append(f"“{label}” holds a placeholder: {value}")
            elif bad_format(kinds.get(key), value):
                fix.append(f"“{label}” {bad_format(kinds[key], value)}. It says: {value}")
        if need.get("requirePhoto") and not it.get("photo"):
            fix.append("The bounty requires a photo.")
        if not sources and need.get("requireCitations", True):
            fix.append("It has no source.")

        read = []
        for u in sources:
            if u not in pages:
                continue
            text, problem = pages[u]
            if problem:
                read.append({"url": u, "result": "unread", "why": problem})
            else:
                result, missing = mention(name, it.get("aliases") or [], text)
                read.append({"url": u, "result": result, "missing": missing})
        results = {r["result"] for r in read}
        # Not proof of a mistake: about a third of the accepted entries we tested did not match by full name either.
        if read and "named" not in results:
            if "parts" in results:
                gone = next(r["missing"] for r in read if r["result"] == "parts")
                look.append("The full name is not on any source page" + (f". Words not found: {', '.join(gone)}." if gone else ", though its separate words are.") + " Read the source. If it uses another name, add that name to the entry; if it is not about this item, replace it.")
            elif "absent" in results:
                look.append("The source pages do not seem to name this item. Read them. If they use another name, add that name to the entry; if not, find a page about this item.")
        for r in read:
            if r["result"] == "unread":
                look.append(f"Open this source yourself: {r['why']}. {r['url']}")
        texts = [pages[u][0] for u in sources if u in pages and pages[u][0]]
        for key, (label, value) in props.items():
            if texts and value not in (None, "") and not bad_format(kinds.get(key), value):
                seen = [value_seen(kinds.get(key), value, t) for t in texts]
                if seen[0] is not None and not any(seen):
                    look.append(f"“{label}” ({value}) was not seen on the source pages.")
        rows.append({"number": i + 1, "name": name or "(no name)", "fix": fix, "look": look, "sources": read, "status": "fix" if fix else "look" if look else "ok"})

    use = {}
    for i, it in enumerate(items):
        for u in dict.fromkeys(it.get("sources") or []):
            use.setdefault(u, []).append(i + 1)
    shared = [{"url": u, "items": n} for u, n in use.items() if len(n) >= 3]
    count = lambda s: sum(r["status"] == s for r in rows)
    return {"items": len(rows), "to_fix": count("fix"), "to_look_at": count("look"), "nothing_found": count("ok"), "shared_sources": shared, "notes": notes, "results": rows}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("draft", help="draft .json or .csv")
    p.add_argument("--bounty", help="requirements saved by bounties.py show")
    p.add_argument("--out", help="write an HTML report here")
    p.add_argument("--offline", action="store_true", help="do not open the source pages")
    a = p.parse_args()
    try:
        need = json.loads(pathlib.Path(a.bounty).read_text("utf-8")) if a.bounty else None
        result = run(load(a.draft), need, offline=a.offline)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as err:
        sys.exit(f"Error: could not check the draft. {err}")
    if a.out:
        from page import page
        pathlib.Path(a.out).write_text(page(result, pathlib.Path(a.draft).stem), "utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
