# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Join, split and number PDFs. Every result is reopened and compared with its source."""
import re

import pymupdf

from common import Refused
from tidy import open_pdf, signed_note


def load(path):
    if path.suffix.lower() != ".pdf":
        raise Refused(f"{path.name} is not a PDF. Save it as a PDF first")
    try:
        d = open_pdf(path.read_bytes())
    except Refused as e:
        raise Refused(f"{path.name}: {e}") from None
    if any(not o.get("on", True) for o in (d.get_ocgs() or {}).values()):
        raise Refused(f"{path.name} has hidden layers, which could become visible. Flatten them first")
    return d


def look(page):
    return page.get_text("text"), page.get_pixmap(dpi=36).samples


def same(result, sources):
    """sources: the original pages, in the order they should appear."""
    d = open_pdf(result)
    if d.page_count != len(sources):
        raise Refused("the final check failed: wrong number of pages")
    for n, source in enumerate(sources):
        if look(d[n]) != look(source):
            raise Refused(f"the final check failed: page {n + 1} does not match its source")


def merge(paths):
    out, toc, sources, notes = pymupdf.open(), [], [], []
    docs = [load(p) for p in paths]
    for path, d in zip(paths, docs):
        start = out.page_count
        toc.append([1, path.stem, start + 1])
        toc += [[level + 1, title, n + start] for level, title, n in d.get_toc() if n > 0]
        out.insert_pdf(d)
        sources += list(d)
        notes += [f"{path.name}: {n}" for n in signed_note(d.get_sigflags() > 0)]
    fixed = []
    for level, title, n in toc:        # a skipped bookmark can leave a gap in the levels
        fixed.append([min(level, fixed[-1][0] + 1 if fixed else 1), title, n])
    out.set_toc(fixed)
    data = out.tobytes(garbage=3, deflate=True)
    same(data, sources)
    return data, len(sources), notes


def ranges(text, total):
    out = []
    for part in text.split(","):
        m = re.fullmatch(r"\s*(\d+)\s*(-\s*(\d+)?)?\s*", part)
        if not m:
            raise Refused(f'"{part.strip()}" is not a page range. Use for example 1-3,4,5-')
        first = int(m[1])
        last = int(m[3]) if m[3] else total if m[2] else first
        if not 1 <= first <= last <= total:
            raise Refused(f'"{part.strip()}" does not fit a file with {total} pages')
        out.append((first, last))
    return out


def split(path, pages, every):
    d = load(path)
    total = d.page_count
    if every is not None and every < 1:
        raise Refused("--every must be 1 or more")
    parts = ranges(pages, total) if pages else [(n, min(n + every - 1, total)) for n in range(1, total + 1, every)]
    width, out = max(3, len(str(total))), []
    for first, last in parts:
        new = pymupdf.open()
        new.insert_pdf(d, from_page=first - 1, to_page=last - 1)
        data = new.tobytes(garbage=4, deflate=True)
        same(data, [d[n] for n in range(first - 1, last)])
        out.append((f"{path.stem}-p{first:0{width}d}-{last:0{width}d}.pdf", data))
    used = {n for first, last in parts for n in range(first, last + 1)}
    missing = [n for n in range(1, total + 1) if n not in used]
    return out, missing, signed_note(d.get_sigflags() > 0)


def number(path, label, position):
    """label(page number, page count) gives the text for that page."""
    d = load(path)
    labels, overlaps, size, margin = [], [], 9, 24
    for i, page in enumerate(d):
        text = label(i + 1, d.page_count)
        width = pymupdf.get_text_length(text, "helv", size)
        area = page.rect            # as seen on screen, after any rotation
        side = position.split("-")[1]
        x = {"left": margin, "center": (area.width - width) / 2, "right": area.width - margin - width}[side]
        y = margin if position.startswith("top") else area.height - margin + size * 0.75
        if x < 0 or width > area.width:
            raise Refused(f"the number is too wide for page {i + 1}")
        box = pymupdf.Rect(x - 1, y - size, x + width + 1, y + size * 0.3) * page.derotation_matrix
        if any(pymupdf.Rect(b[:4]).intersects(box) for b in page.get_text("words")):
            overlaps.append(i + 1)
        page.wrap_contents()
        page.insert_text(pymupdf.Point(x, y) * page.derotation_matrix, text, fontname="helv", fontsize=size, rotate=page.rotation)
        labels.append(text)
    data = d.tobytes(garbage=3, deflate=True)
    source, again = load(path), open_pdf(data)
    for i, text in enumerate(labels):
        got, had = again[i].get_text("words"), source[i].get_text("words")
        if sorted(x[4] for x in got) != sorted([x[4] for x in had] + text.split()):
            raise Refused(f"the final check failed: page {i + 1} was not numbered correctly")
    return data, labels, overlaps, signed_note(d.get_sigflags() > 0)
