#!/usr/bin/env python3
"""Find what makes Word and PowerPoint files hard to use for people with disabilities. Reads only; never goes online."""
import argparse, json, pathlib, posixpath, re, sys
from collections import Counter
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import page
from office import Package, Refused, attr, contrast, drawing_colour, first, is_hex, kid, kids, ln, on, text, up, walk
from rules import RULES

READS = (".docx", ".docm", ".pptx", ".pptm")
OTHER = (".doc", ".ppt", ".pdf", ".xlsx", ".xls", ".odt", ".odp", ".rtf", ".pages", ".key")
EMPTY_ALT = re.compile(r"(?i)\s*(?:[^\s/\\]+\.(?:png|jpe?g|gif|bmp|tiff?|svg|webp|emf|wmf|heic)|(?:picture|image|img|photo|graphic|chart|diagram|table|object|shape|graphicframe|content placeholder|screenshot|logo|icon)[\s_-]*\d*|[\W\d_]+)\s*$")
VAGUE = re.compile(r"(?i)\W*(?:(?:please )?(?:click|tap|press)(?: (?:here|this|this link|on this link|the link))?|here|this|link|this link|(?:read|learn|see|find out|view) more|more(?: info(?:rmation)?| details)?|details|website|web ?page|this (?:page|site|website|article|document|video)|download|continue|go)\W*$")
BULLET = re.compile(r"\s*(?:[•●▪◦‣·*–—-]|\(?\d{1,2}[.)]|\(?[a-zA-Z][.)])\s+\S")
CAPTION = re.compile(r"(?i)(figure|fig|table|source|note|chart|diagram)\b[\s.:]*\d*")
HIGHLIGHT = dict(yellow="FFFF00", green="00FF00", cyan="00FFFF", magenta="FF00FF", blue="0000FF", red="FF0000", darkBlue="000080", darkCyan="008080",
                 darkGreen="008000", darkMagenta="800080", darkRed="800000", darkYellow="808000", darkGray="808080", lightGray="C0C0C0", black="000000", white="FFFFFF")


def short(s, n=80):
    s = " ".join(s.split())
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"


class Report:
    def __init__(self, pkg):
        self.pkg, self.items, self.pale, self.shapes = pkg, [], {}, {}

    def add(self, rule, where, what="", el=None, part=None, **more):
        n = sum(i["rule"] == rule for i in self.items) + 1
        self.items.append({"id": f"{rule}-{n}", "rule": rule, "where": where, "what": what, "_el": el, "_part": part, **more})

    def pale_text(self, fg, bg, need, words, where, el, part):
        """One result per pair of colours, however often it is used."""
        ratio = contrast(fg, bg)
        if ratio < need and words.strip():
            p = self.pale.setdefault((fg.upper(), bg.upper()), {"need": need, "els": [], "where": where, "words": words, "ratio": ratio})
            p["need"] = max(p["need"], need)
            p["els"].append((el, part))

    def finish(self):
        for where, found in self.shapes.items():
            self.add("shape", where, f"{len(found)} shape{'s' * (len(found) > 1)} or drawing{'s' * (len(found) > 1)}", found)
        for (fg, bg), p in self.pale.items():
            n = len(p["els"])
            self.add("contrast", p["where"] + (f", and {n - 1} more place{'s' * (n > 2)}" if n > 1 else ""), short(p["words"]), p["els"], None,
                     colours=[fg, bg], ratio=int(p["ratio"] * 100) / 100, needs=p["need"])


def alt_of(props):
    """(description, is decorative) from the element that names a picture."""
    d = first(props, "decorative")
    return (attr(props, "descr") or "").strip(), d is not None and on(d)


def check_alt(r, props, where, el, part, what, media=None, certain=True):
    words, decorative = alt_of(props) if ln(props) != "shape" else ((attr(props, "alt") or "").strip(), False)
    if decorative:
        return
    if not words and not certain:
        r.shapes.setdefault(where, []).append((props, part))
    elif not words:
        r.add("alt", where, what, props, part, _media=media)
    elif EMPTY_ALT.match(words):
        r.add("altname", where, f"“{short(words)}”", props, part, _media=media)


def check_link(r, words, target, where, el, part):
    words = " ".join(words.split())
    if VAGUE.match(words):
        r.add("link", where, f"“{words}” goes to {short(target, 60)}" if target else f"“{words}”", el, part)
    elif re.match(r"(?i)(https?://|www\.)\S{40,}$", words):
        r.add("link", where, f"A long web address: {short(words, 60)}", el, part)


def check_title(r):
    t = first(r.pkg.part("docProps/core.xml"), "title")
    if t is None or not text(t).strip():
        r.add("doctitle", "Whole file", "", t, "docProps/core.xml")


# Word

class Styles:
    def __init__(self, pkg):
        root = pkg.part("word/styles.xml")
        self.by_id = {attr(s, "styleId"): s for s in kids(root, "style")}
        self.defaults = kid(root, "docDefaults", "rPrDefault", "rPr")
        self.normal = next((k for k, s in self.by_id.items() if attr(s, "type") == "paragraph" and attr(s, "default") in ("1", "true")), None)

    def chain(self, sid):
        seen = []
        while sid in self.by_id and sid not in seen:
            seen.append(sid)
            sid = attr(kid(self.by_id[sid], "basedOn"), "val")
        return [self.by_id[s] for s in seen]

    def name(self, sid):
        return (attr(kid(self.by_id.get(sid), "name"), "val") or sid or "").lower()

    def level(self, p):
        """1 to 9 for a heading, 0 for anything else."""
        ppr = kid(p, "pPr")
        sid = attr(kid(ppr, "pStyle"), "val")
        for holder in [ppr] + [kid(s, "pPr") for s in self.chain(sid)]:
            v = attr(kid(holder, "outlineLvl"), "val")
            if v and v.isdigit():
                return int(v) + 1 if int(v) < 9 else 0
        for s in self.chain(sid):
            if m := re.match(r"heading ([1-9])$", (attr(kid(s, "name"), "val") or "").lower()):
                return int(m[1])
        return 0

    def run(self, r, p, prop):
        """The setting that applies to a run: its own, then its styles, then the file's default."""
        own = kid(r, "rPr")
        for holder in ([own] + [kid(s, "rPr") for s in self.chain(attr(kid(own, "rStyle"), "val"))]
                       + [kid(s, "rPr") for s in self.chain(attr(kid(p, "pPr", "pStyle"), "val") or self.normal)] + [self.defaults]):
            if (e := kid(holder, prop)) is not None:
                return e
        return None

    def paragraph(self, p, prop):
        for holder in [kid(p, "pPr")] + [kid(s, "pPr") for s in self.chain(attr(kid(p, "pPr", "pStyle"), "val") or self.normal)]:
            if (e := kid(holder, prop)) is not None:
                return e
        return None


def runs(p):
    """(run, its text) for a paragraph, without text boxes or deleted text."""
    return [(r, "".join(text(t) for t in walk(r, "t", stop=("txbxContent",)))) for r in walk(p, "r", stop=("txbxContent", "del", "moveFrom"))]


def words_of(p):
    return "".join(t for _, t in runs(p))


def fill(shd):
    """Hex background, None when there is none, or False when it cannot be worked out."""
    v = attr(shd, "fill", "auto")
    if shd is None or (v == "auto" and attr(shd, "val", "clear") in ("clear", "nil")):
        return None
    return v if is_hex(v) and attr(shd, "val", "clear") in ("clear", "nil") else False


def word_background(st, r, p, base):
    if up(p, "txbxContent") is not None:
        return None
    h = st.run(r, p, "highlight")
    if h is not None and attr(h, "val") != "none":
        return HIGHLIGHT.get(attr(h, "val"))
    for f in (fill(st.run(r, p, "shd")), fill(st.paragraph(p, "shd"))):
        if f is not None:
            return f or None
    cell = up(p, "tc")
    while cell is not None:
        f = fill(kid(cell, "tcPr", "shd"))
        if f is not None:
            return f or None
        style = attr(kid(up(cell, "tbl"), "tblPr", "tblStyle"), "val")
        if style and st.name(style) not in ("table grid", "normal table"):
            return None  # the table design may colour this cell
        cell = up(cell, "tc")
    return base


def check_word(r):
    pkg, st = r.pkg, Styles(r.pkg)
    doc, main = pkg.part("word/document.xml"), "word/document.xml"
    base = attr(kid(doc, "background"), "color")
    base = base if is_hex(base) else "FFFFFF"
    check_title(r)
    lang = kid(st.defaults, "lang")
    if not attr(lang, "val") and not any(attr(kid(s, "rPr", "lang"), "val") for s in st.chain(st.normal)):
        r.add("language", "Whole file", "", st.defaults, "word/styles.xml")
    lock = kid(pkg.part("word/settings.xml"), "documentProtection")
    if lock is not None and attr(lock, "enforcement", "0") in ("1", "true", "on"):
        r.add("locked", "Whole file")

    body = kid(doc, "body")
    paragraphs = [p for p in walk(body, "p") if up(p, "txbxContent") is None]
    plain = Counter()
    for p in paragraphs:
        for run, t in runs(p):
            plain[attr(st.run(run, p, "sz"), "val") or "20"] += len(t)
    normal = float(plain.most_common(1)[0][0]) if plain else 20

    parts = [main] + sorted(n for n in pkg.names if re.match(r"word/(header|footer|footnotes|endnotes)\d*\.xml$", n))
    count, levels, last, typed = 0, [], 0, []
    fakes = 0

    def end_list():
        if len(typed) >= 2:
            r.add("list", typed[0][0], f"{len(typed)} lines, from “{short(typed[0][1], 60)}”")
        typed.clear()

    for part in parts:
        rels, place = pkg.rels(part), "Start of the document" if part == main else {"h": "Page header", "f": "Page footer"}.get(part[5], "Notes")
        if "notes" in part:
            place = "Notes"
        seen_text, field = "", None
        for el in walk(pkg.part(part), "p", "tbl", "docPr", "shape", "hyperlink", "sdt", "fldChar", "instrText", "t"):
            kind = ln(el)
            if up(el, "del", "moveFrom") is not None:
                continue
            if kind == "p":
                if up(el, "txbxContent") is None:
                    words = words_of(el)
                    seen_text = words if words.strip() else seen_text
                    count += len(words.split())
                    lvl = st.level(el) if part == main else 0
                    style = st.name(attr(kid(el, "pPr", "pStyle"), "val"))
                    in_table = up(el, "tbl") is not None
                    if lvl and words.strip():
                        if last and lvl > last + 1:
                            r.add("levels", f"Heading “{short(words, 60)}”", f"Heading {last} is followed by Heading {lvl}", el, part)
                        last, place = lvl, f"Under “{short(words, 60)}”"
                        levels.append(lvl)
                    real_list = st.paragraph(el, "numPr") is not None
                    if BULLET.match(words) and not (real_list or lvl or in_table):
                        typed.append((place, words))
                    elif words.strip():
                        end_list()
                    if (part == main and not lvl and not real_list and not in_table and not BULLET.match(words) and looks_like_heading(st, el, words, normal)
                            and not re.match(r"(title|subtitle|caption|toc|quote|intense quote|header|footer|list)", style) and followed(el)):
                        fakes += 1
                        r.add("heading", place, f"“{short(words)}”", el, part)
                for run, t in runs(el):
                    fg = attr(st.run(run, el, "color"), "val") if t.strip() else None
                    if is_hex(fg):
                        bg = word_background(st, run, el, base)
                        size = float(attr(st.run(run, el, "sz"), "val") or 20) / 2
                        big = size >= 18 or (size >= 14 and on(st.run(run, el, "b")))
                        if bg and (up(el, "txbxContent") is None):
                            r.pale_text(fg, bg, 3 if big else 4.5, t, place, (run, el), part)
            elif kind == "tbl":
                rows = kids(el, "tr")
                cells = [len(list(kids(row, "tc"))) for row in rows]
                if len(rows) < 2 or max(cells, default=0) < 2:
                    continue
                head = short(" | ".join("".join(words_of(p) for p in walk(c, "p")) for c in kids(rows[0], "tc")))
                if not on(kid(rows[0], "trPr", "tblHeader")):
                    r.add("header", place, f"First row: {head}" if head.strip(" |") else "The first row is empty", el, part)
                own = [pr for row in rows for c in kids(row, "tc") for pr in kids(c, "tcPr")]
                if any(int(attr(kid(pr, "gridSpan"), "val") or 1) > 1 or kid(pr, "vMerge") is not None for pr in own) or first(kid(el), "tbl") is not None:
                    r.add("merged", place, f"First row: {head}", el, part)
            elif kind == "docPr":
                holder = el.parentNode
                inner = first(holder, "pic", "chart", "relIds", "wgp", "wpc", "wsp")
                sort = ln(inner) if inner is not None else ""
                blip = first(holder, "blip")
                media = rels.get(attr(blip, "embed"), (None, None))[1]
                near = f"Near “{short(seen_text, 60)}”" if seen_text.strip() else ""
                if sort == "wsp":
                    if first(inner, "txbxContent") is None or not "".join(text(t) for t in walk(inner, "t")).strip():
                        check_alt(r, el, place, el, part, near, None, False)
                else:
                    check_alt(r, el, place, el, part, {"chart": "Chart. ", "relIds": "SmartArt diagram. "}.get(sort, "") + near, media)
            elif kind == "shape" and first(el, "imagedata") is not None:
                media = rels.get(attr(first(el, "imagedata"), "id"), (None, None))[1]
                check_alt(r, el, place, el, part, "Older-style picture", media)
            elif kind == "hyperlink":
                target = rels.get(attr(el, "id"), ("", ""))[1]
                check_link(r, words_of(el), target, place, el, part)
            elif kind == "fldChar":
                state = attr(el, "fldCharType")
                if state == "begin":
                    field = {"code": "", "words": "", "on": False}
                elif state == "separate" and field:
                    field["on"] = True
                elif state == "end" and field:
                    if m := re.match(r'\s*HYPERLINK\s+"([^"]+)"', field["code"]):
                        check_link(r, field["words"], m[1], place, None, part)
                    field = None
            elif kind == "instrText" and field:
                field["code"] += text(el)
            elif kind == "t" and field and field["on"]:
                field["words"] += text(el)
            elif kind == "sdt":
                pr = kid(el, "sdtPr")
                if any(kid(pr, k) is not None for k in ("text", "comboBox", "dropDownList", "date", "checkbox", "picture", "richText")) and not (attr(kid(pr, "alias"), "val") or "").strip():
                    r.add("control", place, f"“{short(''.join(text(t) for t in walk(el, 't')), 50)}”", pr, part)
        end_list()
    if not levels and count >= 300:
        r.add("noheads", "Whole file", f"About {count} words" + (f" and {fakes} possible heading{'s' * (fakes > 1)}, listed here" if fakes else ""))
    r.finish()


def looks_like_heading(st, p, words, normal):
    w = words.strip()
    if not 2 < len(w) <= 90 or len(w.split()) > 14 or w[-1] in ".;,!" or CAPTION.match(w) or not re.search(r"[^\W\d_]{2}", w):
        return False
    rs = [r for r, t in runs(p) if t.strip()]
    return all(on(st.run(r, p, "b")) for r in rs) or all(float(attr(st.run(r, p, "sz"), "val") or 20) >= normal + 4 for r in rs)


def followed(p):
    n = p.nextSibling
    while n is not None:
        if n.nodeType == 1 and ln(n) in ("p", "tbl"):
            if ln(n) == "tbl" or words_of(n).strip():
                return True
        n = n.nextSibling
    return False


# PowerPoint

class Theme:
    """Colours and backgrounds that a slide gets from its layout and master."""
    def __init__(self, pkg, slide):
        self.layout = pkg.related(slide, "slideLayout")
        self.master = pkg.related(self.layout, "slideMaster") if self.layout else None
        theme = pkg.related(self.master, "theme") if self.master else None
        self.colours = {}
        if theme and first(pkg.part(slide), "overrideClrMapping") is None:
            for c in kids(kid(pkg.part(theme), "themeElements", "clrScheme")):
                v = next(iter(kids(c)), None)
                self.colours[ln(c)] = attr(v, "val") if ln(v) == "srgbClr" else attr(v, "lastClr")
            names = kid(pkg.part(self.master), "clrMap")
            for k in ("bg1", "tx1", "bg2", "tx2"):
                self.colours[k] = self.colours.get(attr(names, k))
        self.back = None
        for n in (slide, self.layout, self.master):
            bg = kid(pkg.part(n), "cSld", "bg") if n else None
            if bg is not None:
                ref = kid(bg, "bgRef")
                if ref is not None:
                    self.back = drawing_colour(ref, self.colours) if attr(ref, "idx") == "1001" else None
                else:
                    self.back = drawing_colour(kid(bg, "bgPr", "solidFill"), self.colours) if kid(bg, "bgPr", "solidFill") else None
                break
        # Art on the layout or master may sit behind the text, and text boxes can take a fill from there.
        self.art, self.filled = [], False
        for n in (self.layout, self.master):
            for s in kids(kid(pkg.part(n), "cSld", "spTree") if n else None, "sp", "pic", "graphicFrame", "grpSp"):
                if kid(s, "nvSpPr", "nvPr", "ph") is None and kid(s, "nvPicPr", "nvPr", "ph") is None:
                    self.art.append(box(s))
                elif any(ln(f).endswith("Fill") and ln(f) != "noFill" for f in kids(kid(s, "spPr"))):
                    self.filled = True


def box(shape):
    x = kid(shape, "spPr", "xfrm") or kid(shape, "xfrm") or kid(shape, "grpSpPr", "xfrm")
    try:
        ox, oy, w, h = (int(attr(kid(x, a), b)) for a, b in (("off", "x"), ("off", "y"), ("ext", "cx"), ("ext", "cy")))
    except (TypeError, ValueError):
        return None
    return ox, oy, ox + w, oy + h


def overlap(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def shape_text(s):
    return " ".join("".join(text(t) for t in walk(p, "t")) for p in walk(s, "p")).strip()


def is_title(s):
    return attr(kid(s, "nvSpPr", "nvPr", "ph"), "type") in ("title", "ctrTitle")


def check_slides(r):
    pkg = r.pkg
    check_title(r)
    deck = pkg.part("ppt/presentation.xml")
    rels = pkg.rels("ppt/presentation.xml")
    titles, names = {}, []
    for s in walk(kid(deck, "extLst"), "section"):
        names.append((attr(s, "name") or "").strip())
    bad = [n for n in names if not n or n.lower() in ("default section", "untitled section") or names.count(n) > 1]
    if bad and len(names) > 1:
        r.add("sections", "Whole file", ", ".join(f"“{n}”" if n else "(blank)" for n in dict.fromkeys(bad)))
    for number, sid in enumerate(kids(kid(deck, "sldIdLst"), "sldId"), 1):
        name = rels.get(next((a.value for a in sid.attributes.values() if a.name.endswith(":id")), None), (None, None))[1]
        slide = pkg.part(name) if name else None
        if slide is None:
            continue
        where = f"Slide {number}" + (" (hidden)" if attr(slide, "show") in ("0", "false") else "")
        links, theme, tree = pkg.rels(name), Theme(pkg, name), kid(slide, "cSld", "spTree")
        shapes = [e for e in walk(tree, "sp", "pic", "graphicFrame", "grpSp")]
        title = " ".join(filter(None, (shape_text(s) for s in shapes if ln(s) == "sp" and is_title(s))))
        if title:
            titles.setdefault(title.lower(), []).append((where, title))
        else:
            guess = next((shape_text(s) for s in shapes if ln(s) == "sp" and shape_text(s)), "")
            r.add("title", where, f"Starts with “{short(guess, 60)}”" if guess else "No text on the slide", tree, name)
        near = f"On “{short(title, 60)}”" if title else ""

        for s in shapes:
            kind = ln(s)
            props = first(kid(s, "nvSpPr") or kid(s, "nvPicPr") or kid(s, "nvGraphicFramePr") or kid(s, "nvGrpSpPr"), "cNvPr") or kid(kids(s)[0], "cNvPr")
            group, covered = up(s, "grpSp"), False
            while group is not None:
                words, deco = alt_of(kid(group, "nvGrpSpPr", "cNvPr"))
                covered, group = covered or bool(words) or deco, up(group, "grpSp")
            table = first(s, "tbl") if kind == "graphicFrame" else None
            if kind == "pic":
                media = first(kid(s, "nvPicPr"), "videoFile", "audioFile", "wavAudioFile")
                if media is not None:
                    if first(s, "trackLst", "tracksInfo") is None:
                        r.add("media", where, near, props, name)
                elif not covered:
                    check_alt(r, props, where, s, name, near, links.get(attr(first(s, "blip"), "embed"), (None, None))[1])
            elif kind == "graphicFrame" and table is None and not covered:
                sort = {"chart": "Chart. ", "relIds": "SmartArt diagram. "}.get(ln(first(s, "chart", "relIds") or props), "Object. ")
                check_alt(r, props, where, s, name, sort + near)
            elif kind == "sp" and not covered and not shape_text(s) and kid(s, "nvSpPr", "nvPr", "ph") is None:
                check_alt(r, props, where, s, name, near, None, False)
            if table is not None:
                rows = kids(table, "tr")
                if len(rows) > 1 and len(kids(rows[0], "tc")) > 1:
                    head = short(" | ".join(shape_text(c) for c in kids(rows[0], "tc")))
                    if attr(kid(table, "tblPr"), "firstRow", "0") not in ("1", "true"):
                        r.add("header", where, f"First row: {head}", table, name)
                    if any(attr(c, k) for c in walk(table, "tc") for k in ("gridSpan", "rowSpan")):
                        r.add("merged", where, f"First row: {head}", table, name)

        for p in walk(tree, "p"):
            group = []
            for run in kids(p, "r") + [None]:
                h = kid(run, "rPr", "hlinkClick")
                target = links.get(attr(h, "id"), ("", ""))[1] if h is not None and not attr(h, "action") else None
                if group and target != group[0][1]:
                    check_link(r, "".join(text(kid(g, "t")) for g, _ in group), group[0][1], where, [g for g, _ in group], name)
                    group = []
                if target:
                    group.append((run, target))

        slide_contrast(r, theme, tree, where, name)
        reading_order(r, tree, where, name)
        moves = next((t for t in walk(slide, "transition") if attr(t, "advTm") is not None), None)
        if moves is not None:
            r.add("timed", where, f"After {int(attr(moves, 'advTm') or 0) / 1000:g} seconds")
    for same in titles.values():
        if len(same) > 1:
            r.add("sametitle", ", ".join(w for w, _ in same), f"“{short(same[0][1])}”")
    r.finish()


def slide_contrast(r, theme, tree, where, name):
    """Only checks colours set on the text itself, where the background is certain."""
    below = list(theme.art)
    for s in kids(tree, "sp", "pic", "graphicFrame", "grpSp", "cxnSp"):
        here = box(s)
        if ln(s) == "sp":
            pr = kid(s, "spPr")
            own = kid(pr, "solidFill")
            if own is not None:
                bg = drawing_colour(own, theme.colours)
            elif any(kid(pr, k) is not None for k in ("gradFill", "blipFill", "pattFill", "grpFill")) or (kid(s, "style") is not None and kid(pr, "noFill") is None):
                bg = None
            elif (theme.filled and kid(s, "nvSpPr", "nvPr", "ph") is not None) or (below and (here is None or any(b is None or overlap(here, b) for b in below))):
                bg = None
            else:
                bg = theme.back
            for run in walk(kid(s, "txBody"), "r"):
                rp = kid(run, "rPr")
                fg = drawing_colour(kid(rp, "solidFill"), theme.colours) if kid(rp, "solidFill") is not None else None
                if fg and bg and kid(rp, "highlight") is None:
                    size = int(attr(rp, "sz") or 0) / 100
                    # With no size on the text itself, only report what fails even for large text.
                    big = not size or size >= 18 or (size >= 14 and attr(rp, "b") == "1")
                    r.pale_text(fg, bg, 3 if big else 4.5, text(kid(run, "t")) if kid(run, "t") else "", where, (run, None), name)
            if not any(ln(f).endswith("Fill") and ln(f) != "noFill" for f in kids(pr)) and kid(s, "style") is None:
                continue
        below.append(here)


def reading_order(r, tree, where, name):
    items = [(s, box(s)) for s in kids(tree, "sp", "pic", "graphicFrame", "grpSp")
             if (ln(s) != "sp" or shape_text(s)) and attr(kid(s, "nvSpPr", "nvPr", "ph"), "type") not in ("sldNum", "ftr", "dt")]
    labels = lambda s: short(shape_text(s), 40) or attr(first(s, "cNvPr"), "name", "picture")
    for i, (s, _) in enumerate(items):
        if i and ln(s) == "sp" and is_title(s):
            r.add("order", where, f"The title is read after “{labels(items[0][0])}”", tree, name)
            return
    for i, (a, pa) in enumerate(items):
        for b, pb in items[i + 1:]:
            if pa and pb and pb[3] <= pa[1] and pb[1] >= 0 and min(pa[2], pb[2]) - max(pa[0], pb[0]) > 0.5 * min(pa[2] - pa[0], pb[2] - pb[0]):
                r.add("order", where, f"“{labels(b)}” sits above “{labels(a)}” but is read after it", tree, name)
                return


# Files

def check(path):
    pkg = Package(path)
    r = Report(pkg)
    (check_word if pkg.kind == "word" else check_slides)(r)
    order = list(RULES)
    r.items.sort(key=lambda i: order.index(i["rule"]))
    return r


def find(paths):
    files, other = [], []
    for given in map(pathlib.Path, paths):
        if not given.exists():
            raise Refused(f"{given} was not found.")
        for p in sorted(given.rglob("*")) if given.is_dir() else [given]:
            if p.is_file() and not p.name.startswith(("~$", ".")):
                if p.suffix.lower() in READS:
                    files.append(p)
                elif p.suffix.lower() in OTHER:
                    other.append(p)
    return list(dict.fromkeys(files)), list(dict.fromkeys(other))


def save_pictures(report, folder, prefix):
    """Copies out the pictures that need describing, named by result, so that someone can look at them."""
    for i in report.items:
        m = i.get("_media")
        if m and m in report.pkg.names and i["rule"] in ("alt", "altname"):
            end = posixpath.splitext(m)[1].lower()
            if re.fullmatch(r"\.(png|jpe?g|gif|bmp|tiff?|svg|webp|emf|wmf)", end):
                folder.mkdir(parents=True, exist_ok=True)
                out = folder / f"{prefix}{i['id']}{end}"
                out.write_bytes(report.pkg.zip.read(m))
                i["picture"] = str(out)


def public(i):
    return {k: v for k, v in i.items() if not k.startswith("_") and v not in ("", None)}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("paths", nargs="+", help=".docx or .pptx files, or folders of them")
    ap.add_argument("--out", help="also write an HTML report here")
    ap.add_argument("--pictures", help="copy pictures that need a description into this folder")
    ap.add_argument("--limit", type=int, default=80, help="most results to print for each file (the report shows all)")
    a = ap.parse_args()
    try:
        files, other = find(a.paths)
        if not files:
            raise Refused("No Word or PowerPoint files were found." + (" PDF, Excel and older .doc or .ppt files are not checked." if other else ""))
        results = []
        for n, f in enumerate(files, 1):
            try:
                r = check(f)
                if a.pictures:
                    save_pictures(r, pathlib.Path(a.pictures), f"{n}-" if len(files) > 1 else "")
                results.append({"file": str(f), "fingerprint": r.pkg.sha, "kind": r.pkg.kind, "fix": sum(RULES[i["rule"]][0] == "fix" for i in r.items),
                                "look": sum(RULES[i["rule"]][0] == "look" for i in r.items), "results": [public(i) for i in r.items]})
            except Refused as err:
                results.append({"file": str(f), "not_checked": str(err)})
        if a.out:
            pathlib.Path(a.out).write_text(page.page(results, [str(p) for p in other]), "utf-8")
    except (Refused, OSError) as err:
        sys.exit(f"Error: {err}")
    for x in results:
        if len(x.get("results", [])) > a.limit:
            x["not_printed"] = len(x["results"]) - a.limit
            x["results"] = x["results"][:a.limit]
    print(json.dumps({"files": results, "skipped": [str(p) for p in other]}, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
