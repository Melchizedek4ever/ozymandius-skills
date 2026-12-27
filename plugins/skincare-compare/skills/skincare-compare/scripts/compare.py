#!/usr/bin/env python3
"""Compares skincare products by ingredient list and price. Standard library only, no network."""
import argparse
import json
import math
import re
import sys
from pathlib import Path

DATA = json.loads((Path(__file__).parent / "names.json").read_text(encoding="utf-8"))
UNITS = {"ml": ("ml", 1), "l": ("ml", 1000), "cl": ("ml", 10), "fl oz": ("ml", 29.5735), "g": ("g", 1), "kg": ("g", 1000), "mg": ("g", .001), "oz": ("g", 28.3495)}


class Problem(Exception):
    """The input needs fixing before anything can be compared."""


def key(name):
    return re.sub(r"[^a-z0-9]+", " ", str(name).lower().replace("α", "alpha").replace("β", "beta")).strip()


MAY_CONTAIN = re.compile(r"[\[(]?\s*(\bmay contain\b|\+\s*/\s*-).*$", re.I | re.S)
SAME = {key(n): key(group[0]) for group in DATA["same"] for n in group}


def base(name):
    """One key for names that mean the same thing, with or without the common name in brackets."""
    k = key(name)
    return SAME.get(k) or SAME.get(key(re.sub(r"\([^)]*\)", " ", str(name)))) or key(re.sub(r"\([^)]*\)", " ", str(name))) or k


def split_list(text):
    """Splits an ingredient list. Commas inside brackets or numbers (1,2-Hexanediol) do not split."""
    text = re.sub(r"^\s*(full\s+)?(ingredients?|inci)(\s+list)?\s*:", "", str(text), flags=re.I)
    text = MAY_CONTAIN.sub("", text)
    seen, out = set(), []
    for part in re.split(r"[;•\n]|,(?!\d+-)(?![^()\[\]]*[)\]])", text):
        part = re.sub(r"\s+", " ", part).strip(" .*†‡")
        if part and key(part) and base(part) not in seen:
            seen.add(base(part))
            out.append(part)
    return out


def _hit(rule, name, maybe=False):
    pre = "maybe_" if maybe else ""
    forms = {key(name), base(name)}
    exact = {key(n) for n in rule.get("maybe" if maybe else "names", [])} | ({base(n) for n in rule.get("names", [])} if not maybe else set())
    return bool(forms & exact) or any(f.startswith(key(s) + (" " if s.endswith(" ") else "")) for f in forms for s in rule.get(pre + "starts", [])) or any(key(c) in f for f in forms for c in rule.get(pre + "contains", []))


def find_rule(word):
    k = key(word)
    for name, rule in DATA["avoid"].items():
        if k in {key(name), key(name).rstrip("s"), *(key(w) for w in rule.get("other_words", []))}:
            return name, rule
    return None, None


def avoid_check(word, items):
    """yes = named on the label, maybe = often made from it, or could be."""
    group, rule = find_rule(word)
    if rule is None:
        k = key(word)
        if not k:
            raise Problem("avoid has an empty item")
        yes = [i for i in items if f" {k} " in f" {key(i)} " or base(i) == base(word)]
        return {"avoid": word, "yes": yes, "maybe": [], "note": "Checked for this exact name only. It may be listed under another name."}
    rules = [rule] + [DATA["avoid"][r] for r in rule.get("also", [])]
    yes = [i for i in items if any(_hit(r, i) for r in rules)]
    maybe = [i for i in items if i not in yes and any(_hit(r, i, True) for r in rules)]
    return {"avoid": group, "yes": yes, "maybe": maybe, "note": rule.get("note", "")}


def _size(p, name):
    size, unit = p.get("size"), key(p.get("unit", "ml"))
    if size is None:
        return None, None
    if isinstance(size, bool) or not isinstance(size, (int, float)) or not math.isfinite(size) or size <= 0:
        raise Problem(f"{name}: size must be a number above 0")
    if unit not in UNITS:
        raise Problem(f"{name}: unit must be one of {', '.join(UNITS)}")
    return size * UNITS[unit][1], UNITS[unit][0]


def likeness(a, b):
    """0 to 1. Counts shared ingredients, with more weight on those near the start of the lists. Water is left out."""
    def weights(items):
        items = [base(i) for i in items if base(i) != base("Aqua")]
        return {k: 1 / math.sqrt(n) for n, k in enumerate(items, 1)}
    x, y = weights(a), weights(b)
    every = set(x) | set(y)
    return sum(min(x.get(k, 0), y.get(k, 0)) for k in every) / sum(max(x.get(k, 0), y.get(k, 0)) for k in every) if every else 0


def run(data):
    if not isinstance(data, dict):
        raise Problem("the input must be one JSON object")
    products, avoid = data.get("products") or [], data.get("avoid") or []
    if not 1 <= len(products) <= 8:
        raise Problem("give 1 to 8 products, counting ones already owned")
    if not isinstance(avoid, list):
        raise Problem("avoid must be a list")
    if len({p.get("name") for p in products}) < len(products) or not all(p.get("name") for p in products):
        raise Problem("give every product its own name")
    out, lists = [], {}
    for p in products:
        name, price = p["name"], p.get("price")
        if price is not None and (isinstance(price, bool) or not isinstance(price, (int, float)) or not math.isfinite(price) or price < 0):
            raise Problem(f"{name}: price must be a number, without the currency sign")
        amount, kind = _size(p, name)
        items = lists[name] = split_list(p.get("ingredients") or "")
        line = next((n for n, i in enumerate(items, 1) if any(key(i) == key(o) for o in DATA["one_percent"])), None)
        found = []
        for group, rule in DATA["key"].items():
            for n, i in enumerate(items, 1):
                if _hit(rule, i):
                    found.append({"group": group, "name": i, "place": n, "after_one_percent_marker": bool(line and n > line)})
        checks = [avoid_check(w, items) for w in avoid] if items else []
        status = "can't tell" if not items else "contains" if any(c["yes"] for c in checks) else "maybe" if any(c["maybe"] for c in checks) else "not listed" if avoid else "no filter"
        out.append({"name": name, "owned": bool(p.get("owned")), "price": price, "per_100": round(price / amount * 100, 2) if price is not None and amount else None, "per": kind,
                    "ingredient_count": len(items), "short_list": 0 < len(items) < 4, "avoid_status": status, "avoid": checks, "key": found,
                    "stated_percent": p.get("stated_percent") or {}})
    pairs = []
    for i, a in enumerate(products):
        for b in products[i + 1:]:
            x, y = lists[a["name"]], lists[b["name"]]
            if x and y:
                score = likeness(x, y)
                shared = {base(k) for k in x} & {base(k) for k in y} - {base("Aqua")}
                pairs.append({"a": a["name"], "b": b["name"], "lists": "very similar" if score >= .6 else "partly similar" if score >= .3 else "different", "score": round(score, 2),
                              "shared": [k for k in x if base(k) in shared], "only_a": [k for k in x[:12] if base(k) not in {base(z) for z in y}], "only_b": [k for k in y[:12] if base(k) not in {base(z) for z in x}]})
    where = {}
    for r in out:
        for k in r["key"]:
            if r["name"] not in where.setdefault(k["group"], []):
                where[k["group"]].append(r["name"])
    owned = {r["name"] for r in out if r["owned"]}
    overlap = [{"group": g, "products": n} for g, n in where.items() if len(n) > 1 and owned & set(n) and g != "Glycerin"]
    notes = []
    strong = [g for g, r in DATA["key"].items() if r.get("strong") and g in where]
    if len({n for g in strong for n in where[g]}) > 1:
        notes.append(f"More than one product has a strong active ({', '.join(strong)}). Using them together can irritate skin. Add one at a time, and ask a pharmacist if unsure.")
    if "Retinoid" in where:
        notes.append(f"Contains a retinoid: {', '.join(where['Retinoid'])}. Retinoids are not advised in pregnancy. Ask a doctor or pharmacist first.")
    priced = [r for r in out if r["per_100"] is not None]
    if len({r["per"] for r in priced}) > 1:
        notes.append("Some sizes are in ml and some in g, so the prices per 100 are close but not exact.")
    notes += [f"{r['name']}: only {r['ingredient_count']} ingredient(s) given. Check that this is the full list." for r in out if r["short_list"]]
    notes += [f"{p['name']}: the 'may contain' part of the label was not checked. Read it yourself." for p in products if MAY_CONTAIN.search(p.get("ingredients") or "")]
    order = {"not listed": 0, "no filter": 0, "maybe": 1, "can't tell": 2, "contains": 3}
    ranked = sorted((r for r in out if not r["owned"]), key=lambda r: (order[r["avoid_status"]], r["per_100"] is None, r["per_100"] or 0))
    return {"currency": data.get("currency", ""), "avoiding": [find_rule(w)[0] or w for w in avoid], "products": out, "order": [r["name"] for r in ranked], "pairs": pairs, "overlap": overlap, "notes": notes}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", nargs="?", help="JSON file with the products, or - to read from standard input")
    p.add_argument("--out", help="write a comparison page to this new .html file")
    p.add_argument("--groups", action="store_true", help="list the groups the avoid filter knows")
    a = p.parse_args()
    if a.groups:
        print(json.dumps(list(DATA["avoid"])))
        return 0
    if not a.input:
        p.error("give an input file, or use --groups")
    if a.out and Path(a.out).exists():
        p.error(f"{a.out} already exists, choose a new name")
    try:
        text = sys.stdin.read() if a.input == "-" else Path(a.input).read_text(encoding="utf-8-sig")
        result = run(json.loads(text))
    except (OSError, ValueError, AttributeError, TypeError, Problem) as e:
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
