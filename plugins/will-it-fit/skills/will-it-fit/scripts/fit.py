#!/usr/bin/env python3
"""Compares someone's measurements with clothing size charts. Standard library only, no network."""
import argparse
import json
import math
import sys
from pathlib import Path

GIRTH = ["bust", "waist", "hip", "thigh"]
LENGTH = ["shoulder", "sleeve", "inseam", "length"]
NEED = {"top": ["bust"], "jacket": ["bust"], "dress": ["bust", "waist", "hip"], "jumpsuit": ["bust", "waist", "hip"], "trousers": ["waist", "hip"], "skirt": ["waist", "hip"]}
GIVE = {"none": 1, "some": 3, "high": 5}  # cm a body can go over a size before it is called tight
SNUG_COST = {"none": 1.2, "some": .8, "high": .5}
# Usual room between body and finished garment, in cm. Stretch fabric needs less.
EASE = {"close": {"bust": (0, 5), "waist": (0, 4), "hip": (0, 5), "thigh": (0, 4)},
        "regular": {"bust": (5, 10), "waist": (2, 8), "hip": (4, 10), "thigh": (3, 8)},
        "loose": {"bust": (10, 20), "waist": (6, 20), "hip": (8, 22), "thigh": (6, 16)}}
LESS_EASE = {"none": 0, "some": 4, "high": 8}
USUAL = {"bust": (65, 190), "waist": (50, 180), "hip": (70, 200), "thigh": (35, 110)}


class Problem(Exception):
    """The input needs fixing before anything can be compared."""


def _cm(value, unit, where):
    pair = value if isinstance(value, list) else [value]
    if len(pair) not in (1, 2) or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 for v in pair):
        raise Problem(f"{where}: use a number above 0, or [low, high]")
    if unit not in ("cm", "in"):
        raise Problem(f"{where}: unit must be cm or in")
    if pair[0] > pair[-1]:
        raise Problem(f"{where}: the low value is above the high value")
    out = [round(v * (2.54 if unit == "in" else 1), 1) for v in pair]
    return out if isinstance(value, list) else out[0]


def _measures(raw, unit, where, single=False):
    out = {}
    for key, value in (raw or {}).items():
        if key not in GIRTH + LENGTH:
            raise Problem(f"{where}: unknown measurement '{key}'. Use {', '.join(GIRTH + LENGTH)}")
        if value is None:
            continue
        if single and isinstance(value, list):
            raise Problem(f"{where} {key}: use one number")
        out[key] = _cm(value, unit, f"{where} {key}")
    return out


def read_chart(brand, default_unit):
    """Returns sizes with every value as [low, high] in cm, plus warnings about the chart itself."""
    name, unit, kind = brand.get("name") or "Unnamed", brand.get("unit", default_unit), brand.get("chart", "body")
    if kind not in ("body", "garment"):
        raise Problem(f"{name}: chart must be body or garment")
    rows, notes = [], []
    for row in brand.get("sizes") or []:
        values = _measures({k: v for k, v in row.items() if k != "size"}, unit, f"{name} {row.get('size')}")
        if brand.get("flat"):
            values = {k: ([x * 2 for x in v] if isinstance(v, list) else v * 2) if k in GIRTH else v for k, v in values.items()}
        rows.append({"size": str(row.get("size", "?")), "m": values})
    if not rows:
        raise Problem(f"{name}: no sizes given")
    if len({r["size"] for r in rows}) < len(rows):
        raise Problem(f"{name}: the same size appears twice")
    first = next((k for k in GIRTH if sum(k in r["m"] for r in rows) > 1), None)
    if first:
        seen = [max(v) if isinstance(v, list) else v for v in (r["m"][first] for r in rows if first in r["m"])]
        if seen == sorted(seen, reverse=True) and seen[0] > seen[-1]:
            rows.reverse()  # the chart was listed largest first
    for key in GIRTH + LENGTH:
        have = [r for r in rows if key in r["m"]]
        mids = [sum(v) / 2 if isinstance(v, list) else v for v in (r["m"][key] for r in have)]
        if key in GIRTH and any(b < a for a, b in zip(mids, mids[1:])):
            notes.append(f"The {key} numbers do not go up in order. Check the chart was copied correctly, smallest size first.")
        if kind == "body" and key in GIRTH:
            # A single number stands for the middle of a size, so it reaches halfway to its neighbours.
            for i, r in enumerate(have):
                if not isinstance(r["m"][key], list):
                    down = (mids[i] - mids[i - 1]) / 2 if i else None
                    up = (mids[i + 1] - mids[i]) / 2 if i + 1 < len(have) else None
                    down, up = (down if down is not None else up), (up if up is not None else down)
                    r["m"][key] = [round(mids[i] - max(down or 2, 0), 1), round(mids[i] + max(up or 2, 0), 1)]
        odd = [m for m in mids if key in USUAL and not USUAL[key][0] - 5 <= m <= USUAL[key][1] + 10]
        if odd:
            notes.append(f"Some {key} numbers look unusual. Check whether the chart is in inches, or measured flat across.")
    return name, kind, rows, notes


def _word(over, under, give):
    if over > give:
        return "tight"
    if over > 0:
        return "snug"
    return "fits" if under <= 0 else "slightly loose" if under <= 4 else "loose"


def compare(row, kind, you, mine, fit, stretch, keys, skip=()):
    """One size against one person. over = cm too small, under = cm too big."""
    parts, cost = [], 0
    for key in GIRTH:
        if key not in row["m"] or key in skip:
            continue
        size = row["m"][key]
        low, high = size if isinstance(size, list) else (size, size)
        # suits = the measurements this size works for, so every chart type reads the same way.
        if kind == "body" and key in you:
            suits, yours, basis = (low, high), you[key], "body"
        elif kind == "garment" and key in mine:
            suits, yours, basis = (low - 2, high + 2), mine[key], "garment you own"
        elif kind == "garment" and key in you:
            a, b = EASE[fit][key]
            suits, yours, basis = (low - b, high - a + LESS_EASE[stretch]), you[key], "body, with room to move"
        else:
            continue
        over, under = round(max(yours - suits[1], 0), 1), round(max(suits[0] - yours, 0), 1)
        give = GIVE[stretch]
        weight = 1 if key in keys else .4
        cost += weight * (over * SNUG_COST[stretch] if over <= give else over * 3) + weight * under
        parts.append({"area": key, "result": _word(over, under, give), "too_small_cm": over, "too_big_cm": under, "yours_cm": yours, "suits_cm": [round(v, 1) for v in suits], "compared_with": basis})
    return parts, round(cost, 2)


def judge(brand, you, mine, garment, fit, stretch, default_unit, skip=()):
    name, kind, rows, notes = read_chart(brand, default_unit)
    stretch = brand.get("stretch", stretch)
    if stretch not in GIVE:
        raise Problem(f"{name}: stretch must be none, some or high")
    keys = [k for k in NEED[garment] if k not in skip]
    out = {"brand": name, "item": brand.get("item", ""), "chart": kind, "stretch": stretch, "chart_notes": notes, "missing": []}
    tried = []
    for row in rows:
        parts, cost = compare(row, kind, you, mine, fit, stretch, keys, skip)
        have = {p["area"] for p in parts}
        tried.append({"size": row["size"], "parts": parts, "cost": cost, "lack": [k for k in keys if k not in have], "m": row["m"]})
    full = min(len(t["lack"]) for t in tried)
    usable = [t for t in tried if len(t["lack"]) == full and t["parts"]]
    if not usable or full == len(keys):
        wants = "your body measurements" if kind == "body" or not mine else "matching measurements"
        lacking = [k for k in keys if all(k not in r["m"] for r in rows)]
        out.update(verdict="can't tell", size=None, missing=keys,
                   why=f"The chart has no {' or '.join(', '.join(lacking).rsplit(', ', 1))} numbers." if lacking else f"This chart needs {wants}: {', '.join(keys)}.")
        return out
    if len(usable) < len(tried):
        notes.append("Left out sizes with incomplete numbers: " + ", ".join(t["size"] for t in tried if t not in usable) + ".")
    order = {t["size"]: i for i, t in enumerate(tried)}
    # On a tie, someone who likes a loose fit gets the bigger size, and everyone else the smaller one.
    ranked = sorted(usable, key=lambda t: (t["cost"], -order[t["size"]] if fit == "loose" else order[t["size"]]))
    best = ranked[0]
    main = [p for p in best["parts"] if p["area"] in keys]
    tight = [p for p in main if p["result"] == "tight"]
    loose = [p for p in main if p["result"] == "loose"]
    out.update(size=best["size"], parts=best["parts"], missing=best["lack"], also=None)
    say = lambda ps, k: " and ".join(f"{p['area']} by about {p[k]:g} cm" for p in ps)
    if tight and best is usable[-1]:
        out.update(verdict="chart stops too small", size=None, nearest=best["size"], why=f"The largest size listed, {best['size']}, is still too small at the {say(tight, 'too_small_cm')}.")
    elif loose and len(loose) == len(main) and best is usable[0]:
        out.update(verdict="chart starts too big", size=None, nearest=best["size"], why=f"The smallest size listed, {best['size']}, is still too big at the {say(loose, 'too_big_cm')}.")
    elif tight or loose:
        out.update(verdict="compromise", why="; ".join(filter(None, [f"tight at the {say(tight, 'too_small_cm')}" if tight else "", f"loose at the {say(loose, 'too_big_cm')}" if loose else ""])).capitalize() + ".")
        if loose and not tight:
            out["tip"] = "A tailor can usually take this in. Check the seams first."
    else:
        snug = [p for p in main if p["result"] == "snug"]
        easy = [p for p in main if p["result"] == "slightly loose"]
        why = "; ".join(filter(None, [f"snug at the {say(snug, 'too_small_cm')}" if snug else "", f"slightly loose at the {say(easy, 'too_big_cm')}" if easy else ""]))
        out.update(verdict="good match", why=why.capitalize() + "." if why else "Within the size at every point checked.")
    if out["size"] and len(ranked) > 1 and ranked[1]["cost"] - best["cost"] <= 1.5 and not any(p["result"] == "tight" for p in ranked[1]["parts"] if p["area"] in keys):
        out["also"] = {"size": ranked[1]["size"], "note": "Nearly as close. " + ("Choose it for more room." if order[ranked[1]["size"]] > order[best["size"]] else "Choose it for a closer fit.")}
    wear = {**you, **mine} if kind == "garment" else you
    out["lengths"] = []
    for key in LENGTH:
        if key in best["m"] and key in wear:
            low, high = best["m"][key] if isinstance(best["m"][key], list) else [best["m"][key]] * 2
            gap = low - wear[key] if low > wear[key] else high - wear[key] if high < wear[key] else 0
            if abs(gap) > 1:
                out["lengths"].append(f"{key.capitalize()} is about {abs(gap):.1f} cm {'longer' if gap > 0 else 'shorter'} than yours.")
    out["confidence"] = "low" if notes else "partial" if best["lack"] else "good"
    return out


def run(data):
    if not isinstance(data, dict):
        raise Problem("the input must be one JSON object")
    garment, fit, stretch, unit = data.get("garment"), data.get("fit", "regular"), data.get("stretch", "none"), data.get("unit", "cm")
    if garment not in NEED:
        raise Problem(f"garment must be one of: {', '.join(NEED)}")
    if fit not in EASE or stretch not in GIVE:
        raise Problem("fit must be close, regular or loose; stretch must be none, some or high")
    you, mine = _measures(data.get("you"), unit, "you", True), _measures(data.get("my_garment"), unit, "my_garment", True)
    if data.get("my_garment_flat"):
        mine = {k: v * 2 if k in GIRTH else v for k, v in mine.items()}
    if not you and not mine:
        raise Problem("add your measurements under 'you', or a garment that fits under 'my_garment'")
    brands = data.get("brands") or []
    if not 1 <= len(brands) <= 5:
        raise Problem("give 1 to 5 brands")
    notes = [f"Your {k} looks unusual at {v:g} cm. Check the unit." for src in (you, mine) for k, v in src.items() if k in USUAL and not USUAL[k][0] <= v <= USUAL[k][1]]
    skip = data.get("skip") or []
    if not set(skip) <= set(GIRTH):
        raise Problem(f"skip can only list: {', '.join(GIRTH)}")
    return {"garment": garment, "fit": fit, "you": you, "my_garment": mine, "notes": notes,
            "results": [judge(b, you, mine, garment, fit, stretch, unit, skip) for b in brands]}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", help="JSON file with measurements and size charts, or - to read from standard input")
    p.add_argument("--out", help="write a comparison page to this new .html file")
    a = p.parse_args()
    if a.out and Path(a.out).exists():
        p.error(f"{a.out} already exists, choose a new name")
    try:
        text = sys.stdin.read() if a.input == "-" else Path(a.input).read_text(encoding="utf-8-sig")
        result = run(json.loads(text))
    except (OSError, ValueError, Problem) as e:
        print(json.dumps({"error": str(e)}))
        return 2
    if a.out:
        from page import page
        Path(a.out).write_text(page(result), encoding="utf-8")
        result["page"] = a.out
    print(json.dumps(result, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
