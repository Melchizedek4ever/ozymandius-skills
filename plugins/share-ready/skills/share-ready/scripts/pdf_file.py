# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Read and clean text-based PDFs. Text is deleted from the page, not covered."""
import re
from urllib.parse import unquote

import pymupdf

from common import Block, Refused

pymupdf.TOOLS.mupdf_display_errors(False)
pymupdf.TOOLS.mupdf_display_warnings(False)
FLAGS = pymupdf.TEXT_PRESERVE_WHITESPACE      # no ligatures, and keep text outside the visible page
NOTES = {pymupdf.PDF_ANNOT_TEXT, pymupdf.PDF_ANNOT_POPUP, pymupdf.PDF_ANNOT_FILE_ATTACHMENT, pymupdf.PDF_ANNOT_CARET,
         pymupdf.PDF_ANNOT_SOUND, pymupdf.PDF_ANNOT_MOVIE, pymupdf.PDF_ANNOT_RICH_MEDIA}
MARKUP = {pymupdf.PDF_ANNOT_HIGHLIGHT, pymupdf.PDF_ANNOT_UNDERLINE, pymupdf.PDF_ANNOT_STRIKE_OUT, pymupdf.PDF_ANNOT_SQUIGGLY}


def library_problem():
    """Some PyMuPDF releases (seen in 2.2) move the rest of a line when a word is deleted. Test the installed one."""
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 100), "bb aaaa z")        # the fault only shows when text comes before the word
    before = page.search_for("z")[0].x0
    page.add_redact_annot(page.search_for("aaaa")[0], fill=False, cross_out=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
    after = page.search_for("z")
    if not after or abs(after[0].x0 - before) > 0.5:
        return (f"the installed PyMuPDF {pymupdf.VersionBind} moves nearby text when it redacts. "
                'Install a tested version: python3 -m pip install "pymupdf==1.26.7"')
    return None


def light(color):
    if color is None:
        return 1.0
    c = list(color) if isinstance(color, (list, tuple)) else [color]
    if len(c) == 1:
        return c[0]
    if len(c) == 4:
        return (1 - c[3]) * (1 - (0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]))
    return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2] if len(c) == 3 else 1.0


class PdfFile:
    kind = "PDF"

    def __init__(self, data):
        try:
            self.doc = pymupdf.open(stream=data, filetype="pdf")
        except Exception:
            raise Refused("not a readable PDF (it may be damaged)") from None
        d = self.doc
        if d.needs_pass:
            raise Refused("it is password-protected")
        if not d.page_count:
            raise Refused("it has no readable pages")
        self.counts = {}
        self.comments, self.covers, self.pending = [], {}, {}
        self.signed = d.get_sigflags() > 0
        self._inventory()
        self.scanned = self._scanned()
        self._flatten()
        self.pages = [self._read(p) for p in d]
        self.outside = [i + 1 for i, p in enumerate(d) if self._outside(p, *self.pages[i])]
        self.failures = self._failures()

    def _count(self, name, n=1):
        if n:
            self.counts[name] = self.counts.get(name, 0) + n

    def _inventory(self):
        d = self.doc
        meta = [v for k, v in (d.metadata or {}).items() if v and k in ("title", "author", "subject", "keywords", "creator", "producer")]
        self.meta = meta + ([d.get_xml_metadata()] if d.get_xml_metadata() else [])
        self._count("file properties (author, title, software)", len(meta))
        self._count("attached files", d.embfile_count())
        self.off_layers = [o for o in (d.get_ocgs() or {}).values() if not o.get("on", True)]
        self._count("hidden layers", len(self.off_layers))
        root = d.pdf_catalog()
        self.xfa = "XFA" in (d.xref_get_key(root, "AcroForm") or ("", ""))[1]
        if not self.xfa and d.xref_get_key(root, "AcroForm")[0] == "xref":
            self.xfa = d.xref_get_key(int(d.xref_get_key(root, "AcroForm")[1].split()[0]), "XFA")[0] != "null"

    def _scanned(self):
        """Pages whose words are a picture. Their text, if any, comes from OCR and cannot be trusted."""
        bad = []
        for page in self.doc:
            area = abs(page.rect) or 1
            pictures = [pymupdf.Rect(i["bbox"]) & page.rect for i in page.get_image_info()]
            words = page.get_text("text").strip()
            covered = sum(abs(r) for r in pictures if not r.is_empty) / area
            if covered > 0.6 or (not words and (covered > 0.02 or len(page.get_drawings()) > 20)):
                bad.append(page.number + 1)
        return bad

    def _flatten(self):
        """Pull out comments, then turn form fields and drawn shapes into ordinary page content."""
        for page in self.doc:
            for annot in list(page.annots() or []):
                kind = annot.type[0]
                text = " ".join(t for t in (annot.info.get("content"), annot.info.get("title"), annot.info.get("subject")) if t)
                if kind in NOTES | MARKUP and kind != pymupdf.PDF_ANNOT_POPUP:
                    self._count("comments and markup")
                if text:
                    self.comments.append((page.number + 1, text))
                if kind == pymupdf.PDF_ANNOT_REDACT:
                    self.pending.setdefault(page.number, []).append(pymupdf.Rect(annot.rect))
                elif kind == pymupdf.PDF_ANNOT_HIGHLIGHT and light(annot.colors.get("stroke")) < 0.3 and annot.opacity in (-1, 1):
                    points = annot.vertices or []
                    quads = [pymupdf.Quad(points[i:i + 4]).rect for i in range(0, len(points) - 3, 4)]
                    self.covers.setdefault(page.number, []).extend(quads or [pymupdf.Rect(annot.rect)])
                if kind in NOTES | MARKUP | {pymupdf.PDF_ANNOT_REDACT}:
                    page.delete_annot(annot)
            self._count("form fields", len(list(page.widgets() or [])))
        turned = [p.number for p in self.doc if p.rotation]
        for number in turned:         # bring earlier rectangles along when the page is turned upright
            page = self.doc[number]
            turn = page.rotation_matrix
            page.remove_rotation()
            for store in (self.covers, self.pending):
                if number in store:
                    store[number] = [r * turn for r in store[number]]
        self.doc.bake(annots=True, widgets=True)

    @staticmethod
    def _read(page):
        text, boxes = [], []
        for block in page.get_text("rawdict", flags=FLAGS, clip=pymupdf.INFINITE_RECT())["blocks"]:
            for line in block.get("lines", []):
                for span in line["spans"]:
                    for ch in span["chars"]:
                        for c in ch["c"]:
                            text.append(c)
                            boxes.append((pymupdf.Rect(ch["bbox"]), span["size"], ch["origin"], line["dir"]))
                text.append("\n")
                boxes.append(None)
        return "".join(text), boxes

    @staticmethod
    def _outside(page, text, boxes):
        return sum(1 for c, b in zip(text, boxes) if b and not c.isspace() and not b[0].is_empty and not b[0].intersects(page.rect)) > 0

    def _failures(self):
        out = []
        self.invisible = 0
        for page in self.doc:
            shapes = []
            for d in page.get_drawings():
                if d.get("fill") is None or (d.get("fill_opacity") or 1) < 0.95 or len(d["items"]) > 12:
                    continue
                parts = [pymupdf.Rect(i[1]) for i in d["items"] if i[0] == "re"] or [d["rect"]]
                shapes += [(d["seqno"], tuple(r), light(d["fill"])) for r in parts]
            pictures = [(i, pymupdf.Rect(b[1])) for i, b in enumerate(page.get_bboxlog()) if b[0] == "fill-image"]
            covered, white, under, under_box = [], 0, 0, {}
            for span in page.get_texttrace():
                tone = light(span["color"])
                if span.get("type") == 3 or span.get("opacity", 1) == 0:
                    self.invisible += 1
                    continue
                for ch in span["chars"]:
                    if chr(ch[0]).isspace():
                        continue
                    box = pymupdf.Rect(ch[3])
                    mid = pymupdf.Point((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2)
                    over = [s for s in shapes if mid in pymupdf.Rect(s[1])]
                    top = max(over, key=lambda s: s[0], default=None)
                    if top and top[2] < 0.3 and (top[0] > span["seqno"] or tone < 0.3):
                        # A correct redaction box can overlap the edge of the next letter, so one box
                        # counts only when it fully covers at least one letter.
                        whole = top[1][0] <= box.x0 + 0.1 * box.width and top[1][2] >= box.x1 - 0.1 * box.width
                        under_box.setdefault(top, []).append((box, whole))
                    elif top and top[2] > 0.95 and top[0] > span["seqno"]:
                        white += 1
                    elif any(seq > span["seqno"] and mid in r for seq, r in pictures):
                        under += 1
                    elif tone > 0.97 and not over and not any(mid in r for _, r in pictures):
                        self.invisible += 1
            covered += [b for group in under_box.values() if any(w for _, w in group) for b, _ in group]
            covered += [r for r in self.covers.get(page.number, []) if self._holds_text(page, r)]
            marked = [r for r in self.pending.get(page.number, []) if self._holds_text(page, r)]
            self.covers[page.number] = covered + marked
            where = f"page {page.number + 1}"
            if covered:
                out.append({"where": where, "problem": "text is still there under a black box or highlight", "pieces": self._groups(covered)})
            if marked:
                out.append({"where": where, "problem": "text was marked for redaction but never removed", "pieces": len(marked)})
            if white:
                out.append({"where": where, "problem": "text is hidden under a white box (not removed, check it)", "pieces": 1})
            if under:
                out.append({"where": where, "problem": "text sits under an image (not removed, check it)", "pieces": 1})
        self._count("invisible or white text", self.invisible)
        return out

    @staticmethod
    def _holds_text(page, r):
        return any(not ch["c"].isspace() and (ch["bbox"][0] + ch["bbox"][2]) / 2 > r.x0 + 1 and (ch["bbox"][0] + ch["bbox"][2]) / 2 < r.x1 - 1
                   and r.y0 < (ch["bbox"][1] + ch["bbox"][3]) / 2 < r.y1
                   for b in page.get_text("rawdict", flags=FLAGS)["blocks"] for ln in b.get("lines", []) for s in ln["spans"] for ch in s["chars"])

    @staticmethod
    def _merge(rects):
        merged = []
        for r in sorted(rects, key=lambda r: (round(r.y0), r.x0)):
            if merged and abs(merged[-1].y0 - r.y0) < 3 and r.x0 - merged[-1].x1 < 8:
                merged[-1] |= r
            else:
                merged.append(pymupdf.Rect(r))
        return merged

    def _groups(self, rects):
        return len(self._merge(rects))

    # ---- interface
    def blocks(self):
        for i, (text, boxes) in enumerate(self.pages):
            yield Block(text, f"page {i + 1}", lambda spans, i=i: self._erase(i, spans))
        for number, text in self.comments:
            yield Block(text, f"page {number} (comment)", lambda spans: None)
        toc = self.doc.get_toc(simple=False)

        def write_toc(index):
            def write(spans):
                if spans:
                    title = toc[index][1]
                    for s in sorted(spans, key=lambda x: -x.start):
                        title = title[:s.start] + s.replacement + title[s.end:]
                    self.doc.set_toc_item(index, title=title)
            return write
        for index, item in enumerate(toc):
            yield Block(item[1], "bookmark", write_toc(index))
        for page in self.doc:
            for link in page.get_links():
                target = link.get("uri") or link.get("file") or ""
                if target:
                    yield Block(unquote(target),
                                f"page {page.number + 1} (link address)", self._link_writer(page.number, link["xref"]))
        for value in self.meta:
            yield Block(value, "file properties", lambda spans: None)

    def _link_writer(self, number, xref):
        def write(spans):
            if spans:
                page = self.doc[number]
                for link in page.get_links():
                    if link["xref"] == xref:
                        page.delete_link(link)
        return write

    def _erase(self, number, spans):
        page, (text, boxes) = self.doc[number], self.pages[number]
        labels, flat = [], []
        for s in spans:
            lines, current = [], []
            for i in range(s.start, s.end):
                if boxes[i] is None:
                    if current:
                        lines.append(current)
                    current = []
                elif not text[i].isspace():
                    current.append(boxes[i])
            lines += [current] if current else []
            rects = []
            for line in lines:
                r = pymupdf.Rect(line[0][0])
                for b in line:
                    r |= b[0]
                    c = b[0]
                    pad_x, pad_y = c.width * 0.2, c.height * 0.3      # stay clear of neighbouring letters and lines
                    flat.append(pymupdf.Rect(c.x0 + pad_x, c.y0 + pad_y, c.x1 - pad_x, c.y1 - pad_y))
                rects.append((r, line))
            if rects:
                labels.append((s, rects))
        covers = self.covers.get(number, [])
        flat += covers
        for r in flat:
            if not r.is_empty:
                page.add_redact_annot(r, fill=False, cross_out=False)
        if flat:
            page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_PIXELS, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                                  text=pymupdf.PDF_REDACT_TEXT_REMOVE)
        for s, rects in labels:
            main = max(range(len(rects)), key=lambda i: rects[i][0].width)
            for i, (r, line) in enumerate(rects):
                level = abs(line[0][3][0] - 1) < 0.01
                full, base = line[0][1], line[0][2][1]
                if level:       # keep the box off the lines above and below
                    r = pymupdf.Rect(r.x0, max(r.y0, base - 0.85 * full), r.x1, min(r.y1, base + 0.22 * full))
                label = s.replacement
                size = min(full, r.width / max(pymupdf.get_text_length(label, "helv", 1), 0.01))
                if size < 6 and label.startswith("[REDACTED:"):
                    label = "[REDACTED]"
                    size = min(full, r.width / pymupdf.get_text_length(label, "helv", 1))
                if i == main and size >= 4 and level:
                    page.draw_rect(r, color=None, fill=(0.88, 0.88, 0.88))
                    page.insert_text((r.x0, base), label, fontname="helv", fontsize=size)
                else:
                    page.draw_rect(r, color=None, fill=(0, 0, 0))
                    if i == main:
                        self.unlabelled = getattr(self, "unlabelled", 0) + 1
        for r in self._merge(covers):
            page.draw_rect(r, color=None, fill=(0, 0, 0))

    def hidden(self):
        return dict(self.counts)

    def failed(self):
        return self.failures

    def notes(self):
        images = sum(len(p.get_images()) for p in self.doc)
        out = [f"{images} image(s) inside were not read. Look at each one."] if images else []
        if self.signed:
            out.append("The file is digitally signed. A redacted copy will not keep the signature.")
        return out

    def blocker(self):
        def listed(pages):
            return ", ".join(map(str, pages[:10])) + ("..." if len(pages) > 10 else "")
        if self.scanned:
            return f"page(s) {listed(self.scanned)} are scanned images, which this skill cannot read reliably"
        if self.xfa:
            return "it is an XFA form, which cannot be checked. Print it to a new PDF first"
        if self.off_layers:
            return "it has hidden layers that cannot be checked. Flatten the layers first"
        if self.outside:
            return f"page(s) {listed(self.outside)} hold text outside the visible page. Print it to a new PDF first"
        return None

    def clean(self, accept_changes):
        problem = library_problem()
        if problem:
            raise Refused(problem)
        done = ["removed file properties, scripts and editing data"]
        if self.counts.get("comments and markup"):
            done.append(f"removed comments and markup ({self.counts['comments and markup']})")
        if self.counts.get("attached files"):
            done.append(f"removed attached files ({self.counts['attached files']})")
        if self.counts.get("form fields"):
            done.append("turned form fields into plain text")
        gone = sum(f["pieces"] for f in self.failures if "not removed" not in f["problem"])
        if gone:
            done.append(f"removed text left behind by earlier redaction attempts ({gone} pieces)")
        done.append("removed accessibility tags, which can repeat the original text")
        return done

    def save(self):
        d = self.doc
        d.scrub(attached_files=True, embedded_files=True, hidden_text=True, javascript=True, metadata=True, redactions=False,
                remove_links=False, reset_fields=False, reset_responses=True, thumbnails=True, xml_metadata=True)
        root = d.pdf_catalog()
        for key in ("StructTreeRoot", "MarkInfo", "AcroForm", "OpenAction", "AA", "Metadata", "PieceInfo", "Perms", "Collection"):
            if d.xref_get_key(root, key)[0] != "null":
                d.xref_set_key(root, key, "null")
        for page in d:
            for key in ("PieceInfo", "Metadata", "AA", "StructParents", "Thumb"):
                if d.xref_get_key(page.xref, key)[0] != "null":
                    d.xref_set_key(page.xref, key, "null")
        return d.tobytes(garbage=4, deflate=True, clean=True, no_new_id=True)

    def everything(self):
        """All text in the file by a second route, for the final check: raw objects and unpacked streams."""
        d = self.doc
        for page in d:
            yield page.get_text("text", flags=FLAGS, clip=pymupdf.INFINITE_RECT())
        for xref in range(1, d.xref_length()):
            try:
                body = d.xref_object(xref, compressed=True)
                yield body
                for hexed in re.findall(r"<([0-9A-Fa-f]{8,})>", body):
                    raw = bytes.fromhex(hexed + ("0" if len(hexed) % 2 else ""))
                    yield raw.decode("utf-16" if raw[:2] in (b"\xfe\xff", b"\xff\xfe") else "latin-1", "ignore")
                if d.xref_is_stream(xref) and not d.xref_is_image(xref) and not d.xref_is_font(xref):
                    raw = d.xref_stream(xref) or b""
                    if not raw[:4] in (b"\x00\x01\x00\x00", b"OTTO", b"true") and raw[:2] != b"\x01\x00":
                        yield raw.decode("latin-1")
                        yield "".join(re.findall(r"\(((?:[^()\\]|\\.)*)\)", raw.decode("latin-1")))
            except (RuntimeError, ValueError):
                continue
