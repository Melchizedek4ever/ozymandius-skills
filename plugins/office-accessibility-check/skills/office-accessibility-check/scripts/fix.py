#!/usr/bin/env python3
"""Apply approved accessibility fixes to a copy of a Word or PowerPoint file. The original is never changed."""
import argparse, json, pathlib, re, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from office import Refused, attr, contrast, first, is_hex, kid, kids, ln, make, put, set_text, text, up, walk
from scan import EMPTY_ALT, Styles, check, is_title, shape_text

DECORATIVE = "http://schemas.microsoft.com/office/drawing/2017/decorative"
DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main"
RPR = "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color".split()


def words(v, what, limit=400):
    if not isinstance(v, str) or not v.strip():
        raise Refused(f"{what} needs some text.")
    if len(v) > limit or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", v):
        raise Refused(f"{what} is over {limit} characters or has characters Office does not allow.")
    return " ".join(v.split())


def fix_shape(r, i, v):
    if v != {"decorative": True} and len(i["_el"]) > 1:
        raise Refused(f"{i['id']} covers {len(i['_el'])} shapes. Mark them all as decorative, or describe them one by one in Office.")
    for el, part in i["_el"]:
        r.changed.add(part)
        fix_alt(r, {"id": i["id"], "_el": el}, v)


def fix_alt(r, i, v):
    el = i["_el"]
    if v != {"decorative": True}:
        v = words(v, i["id"])
        if EMPTY_ALT.match(v):
            raise Refused(f"{i['id']}: “{v}” does not say what the picture shows.")
        put(el, "alt" if ln(el) == "shape" else "descr", v)
        for d in walk(el, "decorative"):
            d.setAttribute("val", "0")
        return
    if ln(el) == "shape":
        raise Refused(f"{i['id']} is an older-style picture, which cannot be marked as decorative. Describe it instead.")
    put(el, "descr", "")
    doc = el.ownerDocument
    old = first(el, "decorative")
    if old is not None:
        old.setAttribute("val", "1")
        return
    ext = kid(el, "extLst")
    if ext is None:
        ext = doc.createElementNS(DRAWING, "a:extLst")
        ext.setAttribute("xmlns:a", DRAWING)
        el.appendChild(ext)
    e = make(ext, "ext", uri="{C183D7F6-B498-43B3-948B-1728B52AA6E4}")
    d = doc.createElementNS(DECORATIVE, "adec:decorative")
    d.setAttribute("xmlns:adec", DECORATIVE)
    d.setAttribute("val", "1")
    e.appendChild(d)


def fix_header(r, i, v):
    if v is not True:
        raise Refused(f"{i['id']} takes true.")
    el = i["_el"]
    if r.pkg.kind == "slides":
        pr = kid(el, "tblPr")
        if pr is None:
            pr = make(el, "tblPr", el.firstChild)
        pr.setAttribute("firstRow", "1")
        return
    row = kids(el, "tr")[0]
    pr = kid(row, "trPr")
    if pr is None:
        pr = make(row, "trPr", next((c for c in kids(row) if ln(c) != "tblPrEx"), None))
    for old in kids(pr, "tblHeader"):
        pr.removeChild(old)
    make(pr, "tblHeader", next(iter(kids(pr, "ins", "del", "trPrChange")), None))


def fix_heading(r, i, v):
    if v not in (1, 2, 3, 4, 5, 6) or v is True:
        raise Refused(f"{i['id']} takes a heading level from 1 to 6.")
    p, st = i["_el"], Styles(r.pkg)
    sid = next((k for k in st.by_id if st.name(k) == f"heading {v}" and attr(st.by_id[k], "type") == "paragraph"), None)
    if sid is None:
        root = r.pkg.part("word/styles.xml")
        if root is None:
            raise Refused("This document has no style list, so headings must be set in Word.")
        sid = f"Heading{v}"
        while sid in st.by_id:
            sid += "x"
        s = make(root, "style", w_type="paragraph", w_styleId=sid)
        make(s, "name", w_val=f"heading {v}")
        if st.normal:
            make(s, "basedOn", w_val=st.normal)
            make(s, "next", w_val=st.normal)
        make(s, "qFormat")
        make(make(s, "pPr"), "outlineLvl", w_val=str(v - 1))
        r.changed.add("word/styles.xml")
    pr = kid(p, "pPr")
    if pr is None:
        pr = make(p, "pPr", p.firstChild)
    for old in kids(pr, "pStyle", "outlineLvl"):
        pr.removeChild(old)
    make(pr, "pStyle", pr.firstChild, w_val=sid)


def fix_link(r, i, v):
    v = words(v, i["id"], 200)
    el = i["_el"]
    if el is None:
        raise Refused(f"{i['id']} is stored in an older way. Right-click it in Word and choose Edit Hyperlink.")
    ts = [t for g in (el if isinstance(el, list) else [el]) for t in walk(g, "t")]
    r.wording.append(("".join(text(t) for t in ts), v))
    set_text(ts[0], v)
    for t in ts[1:]:
        set_text(t, "")


def fix_title(r, i, v):
    """Fills the empty title box, or adds a title above the slide where it is read out but not shown."""
    v, tree = words(v, i["id"], 200), i["_el"]
    r.wording.append(("", v))
    empty = next((s for s in walk(tree, "sp") if is_title(s) and not shape_text(s)), None)
    a = next((x for x in (kid(empty, "txBody") and kids(kid(empty, "txBody"), "p") or [])), None)
    doc = tree.ownerDocument

    def dml(parent, name, before=None, /, **attrs):
        el = doc.createElementNS(DRAWING, f"a:{name}")
        for k, x in attrs.items():
            el.setAttribute(k, x)
        parent.insertBefore(el, before)
        return el

    if a is not None:
        run = dml(a, "r", kid(a, "endParaRPr"))
        set_text(dml(run, "t"), v)
        return
    if empty is not None:
        raise Refused(f"{i['id']}: the title box on this slide is unusual. Type the title in PowerPoint.")
    biggest = max((int(attr(c, "id") or 0) for c in walk(tree, "cNvPr")), default=1)
    sp = make(tree, "sp", next((c for c in kids(tree) if ln(c) not in ("nvGrpSpPr", "grpSpPr")), None))
    nv = make(sp, "nvSpPr")
    make(nv, "cNvPr", id=str(biggest + 1), name="Title (hidden)")
    dml(make(nv, "cNvSpPr"), "spLocks", noGrp="1")
    make(make(nv, "nvPr"), "ph", type="title")
    x = dml(make(sp, "spPr"), "xfrm")
    dml(x, "off", x="0", y="-1000000")
    dml(x, "ext", cx="9000000", cy="800000")
    body = make(sp, "txBody")
    dml(dml(body, "bodyPr"), "normAutofit")
    dml(body, "lstStyle")
    run = dml(dml(body, "p"), "r")
    dml(run, "rPr", lang="en-US")
    set_text(dml(run, "t"), v)
    if not sp.tagName.startswith("p:") or not doc.documentElement.hasAttribute("xmlns:a"):
        sp.setAttribute("xmlns:a", DRAWING)


def fix_contrast(r, i, v):
    if not isinstance(v, str) or not is_hex(v.lstrip("#")):
        raise Refused(f"{i['id']} takes a colour such as 1F3A5F.")
    v = v.lstrip("#").upper()
    if contrast(v, i["colours"][1]) < i["needs"]:
        raise Refused(f"{i['id']}: {v} is still too close to {i['colours'][1]}. It needs {i['needs']} to 1.")
    for (run, _), part in i["_el"]:
        r.changed.add(part)
        pr = kid(run, "rPr")
        if r.pkg.kind == "slides":
            f = kid(pr, "solidFill")
            for c in kids(f):
                f.removeChild(c)
            make(f, "srgbClr", val=v)
            continue
        if pr is None:
            pr = make(run, "rPr", run.firstChild)
        for old in kids(pr, "color"):
            pr.removeChild(old)
        make(pr, "color", next((c for c in kids(pr) if ln(c) not in RPR), None), w_val=v)


def fix_doctitle(r, i, v):
    v, root = words(v, i["id"], 200), r.pkg.part("docProps/core.xml")
    if root is None:
        raise Refused("This file has no properties to add a title to. Use File > Info in Office.")
    t = i["_el"]
    if t is None:
        t = root.ownerDocument.createElementNS("http://purl.org/dc/elements/1.1/", "dc:title")
        t.setAttribute("xmlns:dc", "http://purl.org/dc/elements/1.1/")
        root.appendChild(t)
    set_text(t, v)


def fix_language(r, i, v):
    if not isinstance(v, str) or not re.fullmatch(r"[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?", v):
        raise Refused(f"{i['id']} takes a language code such as en-US.")
    pr = i["_el"]
    if pr is None:
        raise Refused("This document has no default text settings, so set the language in Word.")
    lang = kid(pr, "lang")
    if lang is None:
        lang = make(pr, "lang", next(iter(kids(pr, "eastAsianLayout", "specVanish", "oMath")), None))
    put(lang, "w:val", v)


def fix_control(r, i, v):
    v, pr = words(v, i["id"], 64), i["_el"]
    for old in kids(pr, "alias"):
        pr.removeChild(old)
    make(pr, "alias", next((c for c in kids(pr) if ln(c) != "rPr"), None), w_val=v)


FIXES = {"alt": fix_alt, "altname": fix_alt, "shape": fix_shape, "header": fix_header, "heading": fix_heading, "levels": fix_heading, "link": fix_link,
         "title": fix_title, "contrast": fix_contrast, "doctitle": fix_doctitle, "language": fix_language, "control": fix_control}


def all_words(pkg):
    """Every word in the document, by part, to prove that nothing else changed."""
    return {n: "".join(text(t) for t in walk(pkg.part(n), "t", "delText", "instrText")) for n in sorted(pkg.names)
            if re.match(r"(word|ppt)/(?!.*_rels).*\.xml$", n)}


def apply(source, plan, out):
    source, out = pathlib.Path(source), pathlib.Path(out)
    if out.exists():
        raise Refused(f"{out} already exists. Choose a new name.")
    if out.suffix.lower() != source.suffix.lower():
        raise Refused(f"The copy must also end in {source.suffix}.")
    r = check(source)
    if any(n.startswith("_xmlsignatures/") for n in r.pkg.names):
        raise Refused("This file is digitally signed, and a changed copy would break the signature.")
    if plan.get("fingerprint") != r.pkg.sha:
        raise Refused("The plan was made for a different version of this file. Scan it again.")
    if not isinstance(plan.get("fixes"), dict) or not plan["fixes"]:
        raise Refused("The plan has no fixes in it.")
    items, before = {i["id"]: i for i in r.items}, all_words(r.pkg)
    r.changed, r.wording = set(), []
    for key, value in plan["fixes"].items():
        if key not in items:
            raise Refused(f"{key} is not in the scan results for this file.")
        i = items[key]
        if i["rule"] not in FIXES:
            raise Refused(f"{key} has to be fixed by hand in Office.")
        FIXES[i["rule"]](r, i, value)
        if i["_part"]:
            r.changed.add(i["_part"])
    r.pkg.save(out, r.changed)
    try:
        after = check(out)
        got, was = all_words(after.pkg), {}
        for n, t in before.items():
            was[n] = len(t)
        grew = sum(len(t) for t in got.values()) - sum(was.values())
        same = all(got.get(n) == t for n, t in before.items() if n not in r.changed)
        if not same or grew != sum(len(new) - len(old) for old, new in r.wording) or (not r.wording and got != before):
            raise Refused("The check afterwards found that other wording had changed, so the copy was deleted.")
        for rule in {items[k]["rule"] for k in plan["fixes"]}:
            asked = sum(items[k]["rule"] == rule for k in plan["fixes"]) if rule != "levels" else 0  # one change can reveal the next
            if sum(x["rule"] == rule for x in after.items) > sum(x["rule"] == rule for x in r.items) - asked:
                raise Refused(f"A “{rule}” fix did not work, so the copy was deleted. Check that the new text says something useful.")
    except BaseException:
        out.unlink(missing_ok=True)
        raise
    return {"saved": str(out), "fixed": len(plan["fixes"]), "results_before": len(r.items), "results_left": len(after.items),
            "wording_changed": [{"from": a, "to": b} for a, b in r.wording]}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("file")
    ap.add_argument("plan", help='JSON: {"fingerprint": "from the scan", "fixes": {"alt-1": "What it shows", "header-1": true}}')
    ap.add_argument("--out", required=True, help="name for the fixed copy")
    a = ap.parse_args()
    try:
        plan = json.loads(pathlib.Path(a.plan).read_text("utf-8"))
        if not isinstance(plan, dict):
            raise Refused("The plan should be a JSON object.")
        print(json.dumps(apply(a.file, plan, a.out), indent=1, ensure_ascii=False))
    except (Refused, OSError, ValueError) as err:
        sys.exit(f"Error: {err}")


if __name__ == "__main__":
    main()
