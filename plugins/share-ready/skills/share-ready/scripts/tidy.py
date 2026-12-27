# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Find what a Word or PDF file reveals besides its visible text, and make a clean copy."""
import re

import pymupdf

from common import Refused
from pdf_file import MARKUP, NOTES, PdfFile
from word_file import KNOWN, WordFile, ln, w

COVERED = "text is still readable under black marks. Redact it properly first"
KEPT_MARKS = "typed or drawn marks on the page (kept, check them)"


# ---- Word
def word_text(f):
    """Visible words by paragraph, as if tracked changes were accepted. [(place, text)]"""
    out = []
    for part, tree in f.trees.items():
        m = re.fullmatch(r"word/(document|footnotes|endnotes|header\d*|footer\d*)\.xml", part)
        if not m:
            continue
        label = "" if m[1] == "document" else re.sub(r"\d+$", "", m[1]) + ", "
        paras, order = {}, {}
        skip = set()
        for el in tree.iter():
            name = ln(el)
            if el.getparent() in skip or name in ("del", "moveFrom", "Fallback"):
                skip.add(el)
                continue
            if name == "p" and el.tag == w("p"):
                order[el] = len(order) + 1
                paras[el] = []
                continue
            piece = {"t": el.text or "", "noBreakHyphen": "-", "br": "\n", "cr": "\n", "tab": "\t"}.get(name)
            if piece is None or not el.tag.startswith("{" + w("p")[1:].split("}")[0] + "}") or ln(el.getparent()) != "r":
                continue
            para = next((a for a in el.iterancestors() if a in paras), None)
            if para is not None:
                paras[para].append(piece)
        out += [(f"{label}paragraph {order[p]}", "".join(t)) for p, t in paras.items() if "".join(t).strip()]
    return out


def word_attention(f):
    """Things a clean copy would still hold."""
    out = {}
    odd = [p for p in f.parts if not KNOWN.match(p) and not p.startswith("_xmlsignatures/")]
    if odd:
        out["embedded files, such as a whole spreadsheet behind a chart (remove in Word)"] = len(odd)
    if any(ln(e) == "altChunk" for p in f._content() for e in f.trees[p].iter()):
        out["imported document (save the file again in Word)"] = 1
    photos = sum(1 for p, raw in f.parts.items() if p.startswith("word/media/") and raw[:2] == b"\xff\xd8" and b"Exif\0\0" in raw[:65536])
    if photos:
        out["photos that may hold camera or location data"] = photos
    faint = f.hidden().get("white or tiny text (not removed, check it)")
    if faint:
        out["white or tiny text"] = faint
    return out


def check_word(data):
    f = WordFile(data)
    remove = {k: v for k, v in f.hidden().items() if "not removed" not in k}
    attention = word_attention(f)
    if f.failed():
        attention[COVERED] = f.failed()[0]["pieces"]
    return remove, attention, signed_note(any(p.startswith("_xmlsignatures/") for p in f.parts))


def clean_word(data, accept_changes):
    f = WordFile(data)
    if f.failed():
        raise Refused(COVERED)
    remove, before = f.hidden(), word_text(f)
    f.clean(accept_changes)
    out = f.save()
    again = WordFile(out)
    left = [k for k in again.hidden() if "not removed" not in k]
    if left:
        raise Refused("the final check failed. Still inside: " + ", ".join(left))
    if not remove.get("hidden text") and word_text(again) != before:
        raise Refused("the final check failed: the visible text changed")
    return out, {k: v for k, v in remove.items() if "not removed" not in k}, word_attention(again)


# ---- PDF
def open_pdf(data):
    try:
        d = pymupdf.open(stream=data, filetype="pdf")
    except Exception:
        raise Refused("not a readable PDF (it may be damaged)") from None
    if d.needs_pass:
        raise Refused("it is password-protected")
    if not d.page_count:
        raise Refused("it has no readable pages")
    return d


def signed_note(signed):
    return ["The file is digitally signed. Any changed copy loses the signature."] if signed else []


def listed(pages):
    return ", ".join(map(str, pages[:10])) + (" and more" if len(pages) > 10 else "")


SCRIPT = re.compile(r"/S\s*/(JavaScript|Launch)\b")


def scripts_in(d):
    n = 0
    for xref in range(1, d.xref_length()):
        try:
            n += bool(SCRIPT.search(d.xref_object(xref, compressed=True)))
        except RuntimeError:       # a gap in the file's object list
            continue
    return n


def drop_scripts(d):
    """Scripts can sit inside other objects, such as a form field, where scrub() does not look."""
    for xref in range(1, d.xref_length()):
        keys = d.xref_get_keys(xref)
        for key in ("AA", "A", "Next"):
            if key in keys and (key == "AA" or SCRIPT.search(d.xref_get_key(xref, key)[1])):
                d.xref_set_key(xref, key, "null")
    if d.xref_get_key(d.pdf_catalog(), "Names/JavaScript")[0] != "null":
        d.xref_set_key(d.pdf_catalog(), "Names/JavaScript", "null")


def form_copy(d):
    """Some forms carry a second, hidden copy of the form and its answers (XFA). Returns the object and key holding it."""
    kind, value = d.xref_get_key(d.pdf_catalog(), "AcroForm")
    xref, key = (int(value.split()[0]), "XFA") if kind == "xref" else (d.pdf_catalog(), "AcroForm/XFA")
    return (xref, key) if kind != "null" and d.xref_get_key(xref, key)[0] != "null" else None


def pdf_removable(d):
    """What clean_pdf takes out. Counted on the file as it is, before anything is changed."""
    marks = kept = attached = 0
    for page in d:
        for a in page.annots() or []:
            kind = a.type[0]
            if kind == pymupdf.PDF_ANNOT_FILE_ATTACHMENT:
                attached += 1
            elif kind in NOTES | MARKUP:
                marks += kind != pymupdf.PDF_ANNOT_POPUP
            elif kind != pymupdf.PDF_ANNOT_REDACT:
                kept += 1
    meta = sum(1 for k, v in (d.metadata or {}).items() if v and k not in ("format", "encryption", "trapped"))
    out = {"comments and highlights": marks, "attached files": attached + d.embfile_count(),
           "file properties (author, title, software, dates)": meta or int(bool(d.get_xml_metadata())),
           "scripts": scripts_in(d), "hidden second copy of the form (XFA)": int(bool(form_copy(d))), "earlier saved versions of the file": max(0, d.version_count - 1)}
    return {k: v for k, v in out.items() if v}, kept


def pdf_attention(data, kept):
    p = PdfFile(data)          # this reader changes its own copy only
    out = {}
    for f in p.failed():
        out[f"{f['where']}: {f['problem'].split(' (')[0]}"] = f["pieces"]
    if p.off_layers:
        out["hidden layers (flatten them first)"] = len(p.off_layers)
    if p.outside:
        out[f"text outside the visible page (page {listed(p.outside)})"] = len(p.outside)
    invisible = p.hidden().get("invisible or white text")
    if invisible:
        out["invisible or white text (normal in a scan with searchable text)"] = invisible
    if kept:
        out[KEPT_MARKS] = kept
    covered = any("not removed" not in f["problem"] for f in p.failed())
    notes = []
    if p.scanned:
        notes.append(f"Page {listed(p.scanned)} is a picture, so its words were not checked.")
    if p.counts.get("form fields"):
        notes.append(f"It has {p.counts['form fields']} form field(s). Filled-in answers stay in the file.")
    return out, notes + signed_note(p.signed), covered


def check_pdf(data):
    remove, kept = pdf_removable(open_pdf(data))
    attention, notes, _ = pdf_attention(data, kept)
    return remove, attention, notes


def words(d):
    return [p.get_text("text") for p in d]


def looks(d):
    return [p.get_pixmap(dpi=36).samples for p in d]


def clean_pdf(data):
    d = open_pdf(data)
    text = words(d)
    remove, kept = pdf_removable(d)
    if pdf_attention(data, kept)[2]:
        raise Refused(COVERED)
    d = open_pdf(d.tobytes(garbage=3))      # rebuild first: PyMuPDF cannot reliably edit files saved in several rounds
    for page in d:
        for a in list(page.annots() or []):
            if a.type[0] in NOTES | MARKUP:
                page.delete_annot(a)
    if form_copy(d):
        if not any(True for page in d for _ in page.widgets() or []):
            raise Refused("it is an XFA-only form. Print it to a new PDF first")
        d.xref_set_key(*form_copy(d), "null")
    picture = looks(d)          # taken once the comments are off, so everything after this must leave the page alone
    for page in d:
        for a in page.annots() or []:       # a drawn mark or typed note keeps its look but not its author
            for key in ("T", "CreationDate", "M", "NM"):
                if d.xref_get_key(a.xref, key)[0] != "null":
                    d.xref_set_key(a.xref, key, "null")
    d.scrub(attached_files=True, embedded_files=True, javascript=True, metadata=True, xml_metadata=True, thumbnails=True,
            clean_pages=False, hidden_text=False, redactions=False, remove_links=False, reset_fields=False, reset_responses=True)
    drop_scripts(d)
    root = d.pdf_catalog()
    for xref, keys in [(root, ("Metadata", "PieceInfo", "OpenAction", "AA", "Collection")),
                       *((p.xref, ("PieceInfo", "Metadata", "AA", "Thumb")) for p in d)]:
        for key in keys:
            if d.xref_get_key(xref, key)[0] != "null":
                d.xref_set_key(xref, key, "null")
    out = d.tobytes(garbage=4, deflate=True)
    again = open_pdf(out)
    left, _ = pdf_removable(again)
    if left:
        raise Refused("the final check failed. Still inside: " + ", ".join(left))
    if words(again) != text or looks(again) != picture:
        raise Refused("the final check failed: a page changed its look")
    attention, notes, _ = pdf_attention(out, kept)
    if remove.get("scripts"):
        notes.append("Scripts were removed, so automatic totals or checks in a form no longer work.")
    return out, remove, attention, notes
