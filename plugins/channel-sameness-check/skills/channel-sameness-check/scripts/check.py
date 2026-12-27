#!/usr/bin/env python3
"""Measures how alike a channel's scripts, titles and thumbnails are. Makes no network connections.

python3 check.py channel.json --scripts folder --out report.html
python3 check.py --scripts folder --out report.html      (scripts only)
"""
import argparse, difflib, html, itertools, json, pathlib, re, sys, unicodedata

# Our own cut-offs, not YouTube's. Unrelated articles we tested shared 0-7% of their wording, template-written ones 34-40%.
SOME, HIGH = 0.10, 0.25
MIN_WORDS, MAX_VIDEOS = 40, 50
TEXT_TYPES = (".txt", ".md", ".srt", ".vtt")
NO_SPACES = ((0x0E00, 0x0EFF), (0x1000, 0x109F), (0x1780, 0x17FF), (0x3040, 0x30FF), (0x3400, 0x4DBF), (0x4E00, 0x9FFF), (0x20000, 0x2FA1F))


def tokens(text):
    """[(word, start, end)]. Works without punctuation, and one character at a time for languages written without spaces."""
    out, start = [], None
    for i, ch in enumerate(text + " "):
        single = any(a <= ord(ch) <= b for a, b in NO_SPACES)
        wordy = not single and (unicodedata.category(ch)[0] in "LMN" or (ch in "'’" and start is not None and i + 1 < len(text) and text[i + 1].isalnum()))
        if wordy and start is None:
            start = i
        elif not wordy and start is not None:
            out.append((unicodedata.normalize("NFKC", text[start:i]).casefold().replace("’", "'"), start, i))
            start = None
        if single and unicodedata.category(ch)[0] in "LMN":
            out.append((ch, i, i + 1))
    return out


def phrase_length(words):
    singles = sum(any(a <= ord(w[0]) <= b for a, b in NO_SPACES) for w in words)
    return 8 if words and singles > len(words) / 2 else 4


def clean_script(text, kind):
    text = text.replace("\r\n", "\n").lstrip("\ufeff")
    if kind not in (".srt", ".vtt"):
        return text
    lines = []
    if kind == ".vtt":
        text = re.sub(r"\A\s*WEBVTT.*?(\n\s*\n|\Z)", "", text, flags=re.S)
        text = re.sub(r"^(NOTE|STYLE|REGION)\b.*?(\n\s*\n|\Z)", "", text, flags=re.S | re.M)
    for block in re.split(r"\n[ \t]*\n", text):
        rows = block.strip().split("\n")
        at = next((i for i, r in enumerate(rows) if "-->" in r), None)
        if at is None:
            continue
        for row in rows[at + 1:]:
            row = html.unescape(re.sub(r"<[^>]+>|\{\\[^}]*\}", "", row)).strip()
            if row and (not lines or lines[-1] != row):  # automatic captions repeat each line
                lines.append(row)
    return "\n".join(lines)


def read_script(path):
    path = pathlib.Path(path)
    if path.suffix.lower() not in TEXT_TYPES:
        raise ValueError(f"{path.name}: use .txt, .md, .srt or .vtt")
    raw = path.read_bytes()
    for enc in ("utf-16",) if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else ("utf-8", "cp1252"):
        try:
            return clean_script(raw.decode(enc), path.suffix.lower())
        except UnicodeDecodeError:
            pass
    raise ValueError(f"{path.name}: could not read the text")


def shared_edge(a, b, limit):
    """Words in an identical opening. YouTube allows the same intro, so it is not counted as repetition."""
    best = 0
    for i, j in itertools.product(range(min(6, len(a))), range(min(6, len(b)))):
        n = 0
        while i + n < min(len(a), limit) and j + n < min(len(b), limit) and a[i + n] == b[j + n]:
            n += 1
        if n >= 5 and n > best:
            best, cut = n, (i + n, j + n)
    return cut if best else (0, 0)


def covered(a, b, n):
    """Which words of a sit in a phrase of n or more words that is also in b."""
    known, mark = {tuple(b[i:i + n]) for i in range(len(b) - n + 1)}, [False] * len(a)
    for i in range(len(a) - n + 1):
        if tuple(a[i:i + n]) in known:
            mark[i:i + n] = [True] * n
    return mark


def compare_scripts(a, b):
    limit = max(5, int(min(len(a), len(b)) * 0.15))
    ia, ib = shared_edge(a, b, limit)
    oa, ob = shared_edge(a[ia:][::-1], b[ib:][::-1], limit)
    ea, eb = len(a) - oa, len(b) - ob
    x, y, n = a[ia:ea], b[ib:eb], phrase_length(a)
    if min(len(x), len(y)) < MIN_WORDS:
        return None
    cx, cy = covered(x, y, n), covered(y, x, n)
    if max(sum(cx), sum(cy)) < 12:  # one or two everyday phrases in a short script
        cx, cy = [False] * len(x), [False] * len(y)
    return {"share": max(sum(cx) / len(x), sum(cy) / len(y)), "body": (ia, ea, ib, eb), "marks": [ia + i for i, m in enumerate(cx) if m], "marks_b": [ib + i for i, m in enumerate(cy) if m], "edges": max(ia, oa)}


def passages(ta, tb, sa, sb, body, count=3):
    """The longest near-identical passages, as [(text, is_shared), ...] for each side."""
    ia, ea, ib, eb = body
    a, b = ta[ia:min(ea, ia + 3000)], tb[ib:min(eb, ib + 3000)]
    n = phrase_length([t[0] for t in a])
    blocks = [m for m in difflib.SequenceMatcher(None, [t[0] for t in a], [t[0] for t in b], autojunk=False).get_matching_blocks() if m.size >= max(2, n // 2)]
    runs = []
    for m in blocks:
        if runs and m.a - (runs[-1][-1].a + runs[-1][-1].size) <= 5 and m.b - (runs[-1][-1].b + runs[-1][-1].size) <= 5:
            runs[-1].append(m)
        else:
            runs.append([m])
    runs = [r for r in runs if max(m.size for m in r) >= n and sum(m.size for m in r) >= 2 * n]

    def side(run, toks, text, key):
        out, last = [], None
        for m in run:
            i = getattr(m, key)
            if last is not None and i > last:
                out.append((text[toks[last - 1][2]:toks[i][1]], False))
            elif last is not None:
                out.append((" ", True))
            out.append((" ".join(text[toks[i][1]:toks[i + m.size - 1][2]].split()), True))
            last = i + m.size
        return out
    picked = sorted(sorted(runs, key=lambda r: -sum(m.size for m in r))[:count], key=lambda r: r[0].a)
    return [{"a": side(r, a, sa, "a"), "b": side(r, b, sb, "b")} for r in picked]


def tidy_titles(titles):
    """Drops an ending such as '| Channel Name' or a hashtag when 3 or more titles share it."""
    ends = [re.findall(r"#\w+|[|•–—]\s*[^|•–—#]+$", t) for t in titles]
    common = {e.strip() for e in itertools.chain(*ends) if sum(e.strip() in t for t in titles) >= 3}
    for e in sorted(common, key=len, reverse=True):
        titles = [t.replace(e, "").strip() for t in titles]
    return titles


def title_groups(titles):
    """Titles built the same way: the same first two words, or mostly the same words in the same order."""
    words = [["#" if any(c.isdigit() for c in t[0]) else t[0] for t in tokens(x)] for x in tidy_titles(titles)]
    links, opening = [], {}
    for i, w in enumerate(words):
        if len(w) >= 3:
            opening.setdefault(tuple(w[:2]), []).append(i)
    links += [g for g in opening.values() if len(g) >= 3]
    for i, j in itertools.combinations(range(len(words)), 2):
        same = sum(m.size for m in difflib.SequenceMatcher(None, words[i], words[j], autojunk=False).get_matching_blocks())
        if same >= 3 and same >= 0.5 * max(len(words[i]), len(words[j])):
            links.append([i, j])
    out = []
    for g in join(links):
        if len(g) >= 3:
            out.append({"videos": g, "pattern": pattern([words[i] for i in g])})
    return sorted(out, key=lambda g: -len(g["videos"]))


def pattern(rows):
    keep = rows[0]
    for r in rows[1:]:
        keep = [w for m in difflib.SequenceMatcher(None, keep, r, autojunk=False).get_matching_blocks() for w in keep[m.a:m.a + m.size]]
    if not keep:
        return "Similar wording"
    out, at, i = [], 0, 0
    for w in keep:
        i = rows[0].index(w, at)
        out += (["…"] if i > at else []) + ["[number]" if w == "#" else w]
        at = i + 1
    return " ".join(out + (["…"] if at < len(rows[0]) else []))


def join(links):
    groups = []
    for link in links:
        hit = [g for g in groups if g & set(link)]
        groups = [g for g in groups if not g & set(link)] + [set(link).union(*hit)]
    return [sorted(g) for g in groups]


def load_image(path, short):
    """Small colour grid plus light-dark edges. A Short's thumbnail often has blurred sides, so only its middle is used."""
    from PIL import Image
    im = Image.open(path).convert("RGB")
    if short and im.width > im.height:
        w = im.height * 9 / 16
        im = im.crop((int((im.width - w) / 2), 0, int((im.width + w) / 2), im.height))
    grid = im.resize((16, 9), Image.Resampling.BILINEAR).convert("YCbCr").tobytes()
    grey = im.convert("L").resize((17, 9), Image.Resampling.BILINEAR).tobytes()
    return grid, [grey[r * 17 + c] < grey[r * 17 + c + 1] for r in range(9) for c in range(16)]


def images_alike(x, y):
    """Close in both colour and layout. Set so that almost no pair from different channels matched in our test."""
    colour = (sum((p - q) ** 2 for p, q in zip(x[0], y[0])) / 144) ** 0.5
    layout = sum(p == q for p, q in zip(x[1], y[1])) / 144
    return colour <= 40 and layout >= 0.66


def level(share):
    return "high" if share >= 0.5 else "some" if share >= 0.2 else "low"


def match_scripts(videos, folder):
    """Attaches script files by video ID or title. Returns the names of files that matched nothing."""
    files = sorted(p for p in pathlib.Path(folder).iterdir() if p.suffix.lower() in TEXT_TYPES and not p.name.startswith("."))
    if not videos:
        videos += [{"title": p.stem, "script": str(p)} for p in files]
        return []
    plain = lambda s: " ".join(t[0] for t in tokens(s.replace("_", " ")))
    spare = []
    for p in files:
        free = [v for v in videos if not v.get("script") and not v.get("script_text")]
        hit = next((v for v in free if v.get("id") and v["id"] in p.name), None)
        if not hit:
            best = max(free, key=lambda v: difflib.SequenceMatcher(None, plain(v["title"]), plain(p.stem)).ratio(), default=None)
            if best and difflib.SequenceMatcher(None, plain(best["title"]), plain(p.stem)).ratio() >= 0.85:
                hit = best
        if hit:
            hit["script"] = str(p)
        else:
            spare.append(p.name)
    return spare


def run(data, base="."):
    base, notes = pathlib.Path(base), list(data.get("notes", []))
    videos = data.get("videos", [])
    if len(videos) < 3:
        raise ValueError("Give at least 3 videos. 10 to 30 works best.")
    if len(videos) > MAX_VIDEOS:
        notes.append(f"Only the first {MAX_VIDEOS} of {len(videos)} videos were checked.")
        videos = videos[:MAX_VIDEOS]
    for i, v in enumerate(videos):
        if not str(v.get("title", "")).strip():
            raise ValueError(f"Video {i + 1} has no title")
    texts, toks = {}, {}
    for i, v in enumerate(videos):
        try:
            text = v.get("script_text") or (read_script(base / v["script"]) if v.get("script") else "")
        except (OSError, ValueError) as err:
            notes.append(f"Script for “{v['title']}” was skipped: {err}")
            continue
        t = tokens(text)
        if len(t) >= MIN_WORDS:
            texts[i], toks[i] = text, t
        elif t:
            notes.append(f"Script for “{v['title']}” is under {MIN_WORDS} words, too short to compare.")

    pairs, marks, intro = [], {i: set() for i in toks}, 0
    for i, j in itertools.combinations(toks, 2):
        r = compare_scripts([t[0] for t in toks[i]], [t[0] for t in toks[j]])
        if r:
            pairs.append({"a": i, "b": j, **r})
            intro = max(intro, r["edges"])
            marks[i].update(r["marks"])
            marks[j].update(r["marks_b"])
    pairs.sort(key=lambda p: -p["share"])
    close = [p for p in pairs if p["share"] >= SOME]
    strong = {i for p in pairs if p["share"] >= HIGH for i in (p["a"], p["b"])}
    scripts = {"checked": len(toks), "level": "not checked", "alike": sorted(strong), "same_intro_words": intro}
    if len(toks) >= 3:
        lev = level(len(strong) / len(toks))
        scripts["level"] = "some" if lev == "low" and close else lev
    scripts["pairs"] = [{"a": p["a"], "b": p["b"], "percent": round(p["share"] * 100)} for p in close[:20]]
    picks, seen = [], set()
    for p in close:  # show different videos rather than one video three times
        if not {p["a"], p["b"]} & seen:
            picks.append(p)
            seen |= {p["a"], p["b"]}
    scripts["examples"] = [{"a": p["a"], "b": p["b"], "percent": round(p["share"] * 100), "passages": passages(toks[p["a"]], toks[p["b"]], texts[p["a"]], texts[p["b"]], p["body"])} for p in picks[:3]]

    groups = title_groups([v["title"] for v in videos])
    in_title = sorted({i for g in groups for i in g["videos"]})
    titles = {"checked": len(videos), "level": level(len(in_title) / len(videos)), "alike": in_title, "groups": groups}

    images = {}
    if any(v.get("thumbnail") for v in videos):
        try:
            import PIL  # noqa: F401
            for i, v in enumerate(videos):
                if v.get("thumbnail"):
                    try:
                        images[i] = load_image(base / v["thumbnail"], v.get("short"))
                    except Exception:
                        notes.append(f"The thumbnail for “{v['title']}” could not be read.")
        except ImportError:
            notes.append("Thumbnails were not measured, because the Pillow package is not installed.")
    links = [[i, j] for i, j in itertools.combinations(images, 2) if bool(videos[i].get("short")) == bool(videos[j].get("short")) and images_alike(images[i], images[j])]
    looks = join(links)
    alike = sorted({i for g in looks for i in g})
    thumbs = {"checked": len(images), "level": level(len(alike) / len(images)) if len(images) >= 3 else "not checked", "alike": alike, "groups": sorted(looks, key=len, reverse=True)}
    if thumbs["level"] == "low" and alike:
        thumbs["level"] = "some"

    by = lambda key: sorted(range(len(videos)), key=lambda i: videos[i][key], reverse=True)[:5] if all(v.get(key) not in (None, "") for v in videos) else []
    newest, top = by("published"), by("views")
    rows = []
    for i, v in enumerate(videos):
        best = max((p for p in pairs if i in (p["a"], p["b"])), key=lambda p: p["share"], default=None)
        why = (["script"] if i in strong else []) + (["title"] if i in in_title else []) + (["thumbnail"] if i in alike else [])
        rows.append({"number": i + 1, "title": v["title"], "planned": bool(v.get("planned")), "newest": i in newest, "most_viewed": i in top,
                     "closest": (best["b"] if best["a"] == i else best["a"]) + 1 if best and best["share"] >= SOME else None,
                     "closest_percent": round(best["share"] * 100) if best else None,
                     "repeated_percent": round(100 * len(marks[i]) / len(toks[i])) if i in toks else None, "repeats_in": why})
    weight = lambda r: (3 * ("script" in r["repeats_in"]) + len(r["repeats_in"]), r["newest"] + r["most_viewed"], r["closest_percent"] or 0)
    first = [r["number"] for r in sorted((r for r in rows if r["repeats_in"]), key=weight, reverse=True)][:5]
    return {"channel": data.get("channel", ""), "scripts": scripts, "titles": titles, "thumbnails": thumbs, "videos": rows, "look_at_first": first, "reading": data.get("reading", []), "notes": notes}


def summary(r):
    """The result without the long passages, with videos numbered from 1."""
    up = lambda x: [i + 1 for i in x]
    s, t, k = r["scripts"], r["titles"], r["thumbnails"]
    return {"scripts": {"level": s["level"], "checked": s["checked"], "alike": up(s["alike"]), "same_intro_or_outro_words": s["same_intro_words"], "closest_pairs": [{"videos": up((p["a"], p["b"])), "shared_wording_percent": p["percent"]} for p in s["pairs"]]},
            "titles": {"level": t["level"], "checked": t["checked"], "groups": [{"pattern": g["pattern"], "videos": up(g["videos"])} for g in t["groups"]]},
            "thumbnails": {"level": k["level"], "checked": k["checked"], "groups": [up(g) for g in k["groups"]]},
            "look_at_first": r["look_at_first"], "videos": r["videos"], "notes": r["notes"]}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("channel", nargs="?", help="channel.json, from feed.py or written by hand")
    p.add_argument("--scripts", help="folder of scripts or caption files")
    p.add_argument("--out", help="write an HTML report here")
    a = p.parse_args()
    if not a.channel and not a.scripts:
        p.error("give channel.json, --scripts folder, or both")
    try:
        data = json.loads(pathlib.Path(a.channel).read_text("utf-8")) if a.channel else {"videos": []}
        base = pathlib.Path(a.channel).resolve().parent if a.channel else pathlib.Path(".")
        if a.scripts:
            spare = match_scripts(data["videos"], pathlib.Path(a.scripts).resolve())
            if spare:
                data.setdefault("notes", []).append("Script files that matched no video: " + ", ".join(spare))
        result = run(data, base)
    except (OSError, ValueError, KeyError) as err:
        sys.exit(f"Error: {err}")
    if a.out:
        from page import page
        pathlib.Path(a.out).write_text(page(result, data["videos"], base), "utf-8")
    print(json.dumps(summary(result), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
