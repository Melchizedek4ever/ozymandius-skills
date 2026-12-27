# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Word-by-word comparison of two documents. Layout is ignored, so a Word file can be compared with its PDF."""
import html
import re
from difflib import SequenceMatcher

from common import Refused, TextFile
from tidy import listed, open_pdf, word_text
from word_file import WordFile

QUOTES = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u00a0": " ", "\u00ad": None,
                        "\ufb01": "fi", "\ufb02": "fl"})
LIMIT = 20_000_000       # above this many word pairs, a rewritten passage is shown whole
MOST_EDITS = 2000


def read(path):
    """([(word, place, starts a paragraph)], notes)"""
    data, suffix, notes = path.read_bytes(), path.suffix.lower(), []
    if suffix == ".docx":
        f = WordFile(data)
        if f.hidden().get("tracked changes"):
            notes.append(f"{path.name} has tracked changes. It was compared as if they were all accepted.")
        pieces = word_text(f)
    elif suffix == ".pdf":
        pieces, empty = [], []
        for page in open_pdf(data):
            text = page.get_text("text")
            pieces.append((f"page {page.number + 1}", re.sub(r"-\n(?=\w)", "-", text)))
            if not text.strip():
                empty.append(page.number + 1)
        if empty:
            notes.append(f"{path.name}: page {listed(empty)} has no readable text and was NOT compared.")
    elif suffix in (".txt", ".md"):
        pieces = [(f"line {n}", line) for n, line in enumerate(TextFile(data).text.splitlines(), 1)]
    else:
        raise Refused("only Word, PDF and text files can be compared")
    words = [(t, where, i == 0) for where, text in pieces for i, t in enumerate(text.translate(QUOTES).split())]
    if not words:
        raise Refused(f"{path.name} has no readable text")
    return words, notes


def sentences(words):
    out, start = [], 0
    for i, (t, _, _) in enumerate(words):
        if re.search(r"[.;:?!][\"')\]]*$", t):
            out.append((start, i + 1))
            start = i + 1
    return out + ([(start, len(words))] if start < len(words) else [])


def align(a, b):
    """Shortest edit between two lists (Myers), as difflib opcodes. Falls back to difflib when almost everything differs."""
    start = 0
    while start < min(len(a), len(b)) and a[start] == b[start]:
        start += 1
    end = 0
    while end < min(len(a), len(b)) - start and a[-1 - end] == b[-1 - end]:
        end += 1
    x_max, y_max = len(a) - start - end, len(b) - start - end
    furthest, trace, found = {1: 0}, [], False
    for d in range(min(x_max + y_max, MOST_EDITS) + 1):
        trace.append(dict(furthest) if d == 0 else {k: furthest[k] for k in range(-d - 1, d + 2) if k in furthest})
        for k in range(-d, d + 1, 2):
            down = k == -d or (k != d and furthest[k - 1] < furthest[k + 1])
            x = furthest[k + 1] if down else furthest[k - 1] + 1
            while x < x_max and 0 <= x - k < y_max and a[start + x] == b[start + x - k]:
                x += 1
            furthest[k] = x
            if x >= x_max and x - k >= y_max:
                found = True
                break
        if found:
            break
    if not found:
        return SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
    pairs, x, y = [], x_max, y_max
    for d in range(len(trace) - 1, -1, -1):
        seen, k = trace[d], x - y
        down = k == -d or (k != d and seen[k - 1] < seen[k + 1])
        before = k + 1 if down else k - 1
        px = seen[before] if d else 0
        py = px - before if d else 0
        while x > px and y > py:
            x, y = x - 1, y - 1
            pairs.append((start + x, start + y))
        x, y = px, py
    pairs = [(i, i) for i in range(start)] + pairs[::-1] + [(len(a) - end + i, len(b) - end + i) for i in range(end)]
    out, i, j = [], 0, 0
    for x, y in [*pairs, (len(a), len(b))]:
        if x > i or y > j:
            out.append(("replace" if x > i and y > j else "delete" if x > i else "insert", i, x, j, y))
        if x < len(a) and y < len(b):
            out.append(("equal", x, x + 1, y, y + 1))
        i, j = x + 1, y + 1
    return out


def diff(a, b):
    """[(same, a from, a to, b from, b to)] over whole documents: sentences first, then words where they differ."""
    ka, kb = [t for t, _, _ in a], [t for t, _, _ in b]
    sa, sb = sentences(a), sentences(b)
    spans = []

    def add(same, *span):
        if span[0] == span[1] and span[2] == span[3]:
            return
        if spans and spans[-1][0] == same:
            spans[-1] = (same, spans[-1][1], span[1], spans[-1][3], span[3])
        else:
            spans.append((same, *span))
    for tag, i1, i2, j1, j2 in align([tuple(ka[s:e]) for s, e in sa], [tuple(kb[s:e]) for s, e in sb]):
        a1 = sa[i1][0] if i1 < len(sa) else len(a)
        a2 = sa[i2 - 1][1] if i2 > i1 else a1
        b1 = sb[j1][0] if j1 < len(sb) else len(b)
        b2 = sb[j2 - 1][1] if j2 > j1 else b1
        if tag != "replace" or (a2 - a1) * (b2 - b1) > LIMIT:
            add(tag == "equal", a1, a2, b1, b2)
            continue
        for t, p1, p2, q1, q2 in SequenceMatcher(None, ka[a1:a2], kb[b1:b2], autojunk=False).get_opcodes():
            add(t == "equal", a1 + p1, a1 + p2, b1 + q1, b1 + q2)
    return spans


def changes(a, b, spans):
    out = []
    for same, a1, a2, b1, b2 in spans:
        if not same:
            old, new = " ".join(t for t, _, _ in a[a1:a2]), " ".join(t for t, _, _ in b[b1:b2])
            out.append({"type": "changed" if old and new else "removed" if old else "added", "old": old, "new": new,
                        "old_place": a[min(a1, len(a) - 1)][1], "new_place": b[min(b1, len(b) - 1)][1]})
    return out


STYLE = """body{font:16px/1.6 Georgia,serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1b1f27;background:#fff}
h1{font:600 1.5rem/1.3 system-ui,sans-serif}h2{font:600 1.05rem system-ui,sans-serif;margin-top:2rem}
.sum,.note,nav,small{font-family:system-ui,sans-serif;font-size:.9rem}.note{background:#fff4d6;padding:.5rem .8rem;border-radius:6px}
del{background:#fde2e0;color:#8f1d14}ins{background:#d9f2e0;color:#0f5a2b;text-decoration:underline}
nav li{margin:.35rem 0;overflow-wrap:anywhere}nav a{color:inherit}p{margin:.6rem 0;overflow-wrap:anywhere}"""


def page(old_name, new_name, a, b, spans, found, notes):
    def cut(t):
        return html.escape(t if len(t) <= 160 else t[:160] + "...")
    count = {k: sum(c["type"] == k for c in found) for k in ("changed", "added", "removed")}
    out = [f"<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Comparison</title><style>{STYLE}</style>",
           f"<h1>{html.escape(old_name)} &rarr; {html.escape(new_name)}</h1>",
           f"<p class=sum>{len(found)} difference(s): {count['changed']} changed, {count['added']} added, {count['removed']} removed. "
           "<del>Removed text</del> <ins>Added text</ins></p>"]
    out += [f"<p class=note>{html.escape(n)}</p>" for n in notes]
    if found:
        out.append("<nav><h2>Differences</h2><ol>")
        for n, c in enumerate(found, 1):
            place = c["new_place"] if c["new"] else c["old_place"] + " of the old file"
            text = " ".join(f"<{t}>{cut(c[k])}</{t}>" for t, k in (("del", "old"), ("ins", "new")) if c[k])
            out.append(f"<li><a href='#c{n}'>{html.escape(place)}</a>: {text}</li>")
        out.append("</ol></nav>")
    out.append("<h2>Full text</h2><p>")
    n, started = 0, False
    for same, a1, a2, b1, b2 in spans:
        if not same:
            n += 1
            out.append(f"<span id=c{n}>")
        for tag, words in ([("", b[b1:b2])] if same else [("del", a[a1:a2]), ("ins", b[b1:b2])]):
            block = []
            for t, _, first in words:
                if first:
                    block.append("\0")
                block.append(html.escape(t))
            for i, piece in enumerate(" ".join(block).split("\0")):
                if i and started:
                    out.append("<br><br>")
                started = started or bool(piece.strip())
                if piece.strip():
                    out.append(f"<{tag}>{piece.strip()}</{tag}> " if tag else piece.strip() + " ")
        if not same:
            out.append("</span>")
    return "\n".join(out) + "</p></html>\n"


def compare(old, new):
    a, notes_a = read(old)
    b, notes_b = read(new)
    spans = diff(a, b)
    found = changes(a, b, spans)
    # Rebuild both documents from the result, so nothing can be missing from the report.
    if [i for s in spans for i in range(s[1], s[2])] != list(range(len(a))) or [i for s in spans for i in range(s[3], s[4])] != list(range(len(b))):
        raise Refused("the comparison did not cover the whole text")
    notes = notes_a + notes_b + ["Only words were compared. Formatting, images, comments and automatic list numbers were not."]
    return found, notes, page(old.name, new.name, a, b, spans, found, notes)
