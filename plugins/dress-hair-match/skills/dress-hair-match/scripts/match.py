#!/usr/bin/env python3
"""Ranks hairstyles for a dress and draws a lookbook. Standard library only, no network."""
import argparse
import html
import json
import re
import sys
from pathlib import Path

from draw import sketch

DATA = json.loads((Path(__file__).parent / "styles.json").read_text(encoding="utf-8"))
LENGTHS = ["pixie", "chin", "shoulder", "long"]
TEXTURES = ["straight", "wavy", "curly", "coily", "braids-locs"]
LEVELS = {"casual": 1, "smart": 2, "formal": 3}


def suggest(neckline, length, texture, occasion="smart", minutes=None, humid=False, back_detail=False, earrings=False, avoid=(), count=4):
    """Best first. Drops styles the hair cannot do, then scores the rest."""
    rule, level, picks = DATA["necklines"][neckline], LEVELS[occasion], []
    for style in DATA["styles"]:
        kind = style["kind"]
        if length not in style["lengths"] or texture not in style["textures"] or kind in avoid or style["id"] in avoid:
            continue
        if minutes is not None and style["minutes"] > minutes:
            continue
        score, why, watch = rule[kind] * 10, [], []
        short = length == "pixie"
        why.append("Short hair already leaves the neckline clear." if short else rule["why"][kind])
        if short:
            score = 30
        gap = min(abs(level - d) for d in style["dress"])
        score -= gap * 8
        if gap:
            watch.append(f"Usually worn for {'dressier' if level < min(style['dress']) else 'more relaxed'} occasions.")
        elif level == 3 and min(style["dress"]) == 2:
            score += 2
        if humid:
            score += 3 if style["humid"] else -8
            if not style["humid"]:
                watch.append("May drop or frizz in humid weather.")
        if back_detail and not short:
            score += {"up": 6, "side": 2, "half": -4, "down": -8}[kind]
            if kind == "up":
                why.append("Shows the detail on the back of the dress.")
            elif kind in ("half", "down"):
                watch.append("Covers the detail on the back of the dress.")
        if earrings and not short:
            score += {"up": 4, "side": 2, "half": 1, "down": -4}[kind]
            if kind == "up":
                why.append("Leaves room for statement earrings.")
            elif kind == "down":
                watch.append("Can hide statement earrings.")
        picks.append({"id": style["id"], "name": style["name"], "kind": kind, "shape": style["shape"], "score": score, "fit": "strong" if score >= 28 else "good" if score >= 18 else "possible",
                      "why": why, "watch": watch, "minutes": style["minutes"], "steps": style["steps"], "ask": style["ask"]})
    picks.sort(key=lambda p: (-p["score"], p["minutes"], p["id"]))
    # Show some variety: no repeated shape, and at most half from one kind, when others exist.
    chosen, rest = [], []
    for p in picks:
        same = sum(c["kind"] == p["kind"] for c in chosen)
        repeat = any(c["shape"] == p["shape"] for c in chosen)
        (rest if repeat or same >= max(2, (count + 1) // 2) or len(chosen) >= count else chosen).append(p)
    chosen += rest[:count - len(chosen)]
    chosen.sort(key=lambda p: (-p["score"], p["minutes"], p["id"]))
    return chosen


def lookbook(plan, art_for=None, extra=""):
    """art_for(look) may return HTML to show in place of the sketch."""
    esc, d = html.escape, plan["dress"]
    cards = ""
    for i, p in enumerate(plan["looks"]):
        art = art_for(p) if art_for else None
        art = art or sketch(d["neckline"], p["shape"], d["length"], d["texture"], d["dress_color"], d["hair_color"], d["skin_color"], esc(f"Sketch: {p['name']}", True))
        watch = "".join(f"<p class=w>{esc(w)}</p>" for w in p["watch"])
        steps = "".join(f"<li>{esc(s)}</li>" for s in p["steps"])
        cards += (f'<article{" class=top" if i == 0 else ""}><div class=art>{art}</div><div><h2>{esc(p["name"])}</h2><p class=m>{esc(p["fit"].capitalize())} match, about {p["minutes"]} min</p>'
                  f'<p>{esc(" ".join(p["why"]))}</p>{watch}<details{" open" if i == 0 else ""}><summary>How to do it</summary><ol>{steps}</ol></details><p class=a><b>Ask your stylist:</b> {esc(p["ask"])}</p></div></article>')
    facts = ", ".join([d["neckline"].replace("-", " ") + " neckline", d["length"] + "-length hair", d["texture"].replace("braids-locs", "braids or locs"), d["occasion"]])
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{esc(plan["title"])}</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#2b1420;font:16px/1.5 system-ui,sans-serif}}header{{background:{d["dress_color"]};color:{_ink(d["dress_color"])};padding:36px max(3vw,16px,calc(50vw - 602px))}}h1{{font:700 clamp(30px,5vw,46px)/1.08 Georgia,serif;margin:0 0 6px}}header p{{margin:0}}
main{{max-width:1280px;margin:auto;padding:28px max(3vw,16px);display:grid;gap:24px;grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr))}}article{{border:1px solid #dccbd3;border-radius:14px;overflow:hidden}}article>div:last-child{{padding:16px 18px}}.art{{background:#f8e6ec;text-align:center}}svg{{height:270px;max-width:100%;display:block;margin:auto}}
h2{{font:700 23px/1.2 Georgia,serif;margin:0}}p{{margin:8px 0}}.m{{color:#7b5164;margin:2px 0}}.w{{color:#8a3b00}}.w::before{{content:"Note: ";font-weight:700}}summary{{cursor:pointer;font-weight:600;padding:6px 0}}ol{{margin:0;padding-left:20px}}
@media(min-width:900px){{.top{{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr)}}.top svg{{height:360px}}.top>div:last-child{{align-self:center;padding:24px 32px}}}}footer{{max-width:1280px;margin:auto;padding:0 max(3vw,16px) 32px;color:#7b5164}}@media print{{article{{break-inside:avoid}}}}
</style></head><body><header><h1>{esc(plan["title"])}</h1><p>{esc(facts[0].upper() + facts[1:])}</p></header><main>{cards}{extra}</main><footer>Sketches show the general shape, not a real person. These are styling conventions, not rules.</footer></body></html>"""


def _ink(color):
    r, g, b = (int(color[i:i + 2], 16) for i in (1, 3, 5))
    return "#1d0e16" if r * .299 + g * .587 + b * .114 > 150 else "#ffffff"


def _color(value):
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        raise argparse.ArgumentTypeError("use a colour like #1f7a5a")
    return value


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--neckline", required=True, choices=list(DATA["necklines"]))
    p.add_argument("--length", required=True, choices=LENGTHS)
    p.add_argument("--texture", required=True, choices=TEXTURES)
    p.add_argument("--occasion", default="smart", choices=list(LEVELS))
    p.add_argument("--minutes", type=int, help="most time available for styling")
    p.add_argument("--humid", action="store_true")
    p.add_argument("--back-detail", action="store_true")
    p.add_argument("--earrings", action="store_true")
    p.add_argument("--avoid", default="", help="kinds or style ids to leave out, comma separated: up, half, down, side")
    p.add_argument("--count", type=int, default=4, choices=range(1, 7))
    p.add_argument("--title", default="Hairstyles for your dress")
    p.add_argument("--dress-color", type=_color, default="#1f7a5a")
    p.add_argument("--hair-color", type=_color, default="#3a2418")
    p.add_argument("--skin-color", type=_color, default="#b98262")
    p.add_argument("--out", help="write the lookbook to this new .html file")
    p.add_argument("--plan", help="write the plan to this new .json file")
    a = p.parse_args()
    avoid = [x.strip() for x in a.avoid.split(",") if x.strip()]
    known = {"up", "half", "down", "side", *(s["id"] for s in DATA["styles"])}
    if set(avoid) - known:
        p.error(f"unknown in --avoid: {', '.join(sorted(set(avoid) - known))}")
    for path in filter(None, (a.out, a.plan)):
        if Path(path).exists():
            p.error(f"{path} already exists, choose a new name")
    looks = suggest(a.neckline, a.length, a.texture, a.occasion, a.minutes, a.humid, a.back_detail, a.earrings, avoid, a.count)
    plan = {"title": a.title, "dress": {"neckline": a.neckline, "length": a.length, "texture": a.texture, "occasion": a.occasion, "dress_color": a.dress_color, "hair_color": a.hair_color, "skin_color": a.skin_color}, "looks": looks}
    if not looks:
        print(json.dumps({"looks": [], "note": "Nothing fits these limits. Relax the time limit or --avoid."}))
        return 1
    if a.out:
        Path(a.out).write_text(lookbook(plan), encoding="utf-8")
    if a.plan:
        Path(a.plan).write_text(json.dumps(plan, indent=1), encoding="utf-8")
    print(json.dumps({"looks": looks, "lookbook": a.out, "plan": a.plan}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
