#!/usr/bin/env python3
"""Checks a cosmetic label against the EU fragrance allergen rules. Standard library only, no network."""
import argparse
import json
import math
import re
import sys
from datetime import date
from pathlib import Path

LAW = json.loads((Path(__file__).parent / "allergens.json").read_text(encoding="utf-8"))
CAS = re.compile(r"\d{2,7}-\d{2}-\d")


class Problem(Exception):
    """The input needs fixing before anything can be checked."""


def _key(name):
    name = re.sub(r"[*†‡°¹²³]+", "", str(name)).lower().replace("α", "alpha").replace("β", "beta").replace("δ", "delta").replace("γ", "gamma")
    return re.sub(r"[^a-z0-9]+", " ", name).strip()


def _index():
    names, numbers = {}, {}
    for entry in LAW["allergens"]:
        for name in [entry["label"], *entry["names"], *entry["aliases"]]:
            names.setdefault(_key(name), entry)
        for cas in entry["cas"]:
            numbers.setdefault(cas, []).append(entry)
    return names, numbers, {_key(n): b for b in LAW["banned"] for n in [b["name"], *b["aliases"]]}, {c: b for b in LAW["banned"] for c in b["cas"]}


NAMES, NUMBERS, BANNED, BANNED_CAS = _index()


def identify(name, cas=""):
    """Returns (entry, banned entry, problem). A name and CAS number that disagree are never guessed at."""
    cas = str(cas or "").strip()
    if cas and (not CAS.fullmatch(cas) or sum(int(d) * i for i, d in enumerate(reversed(cas.replace("-", "")[:-1]), 1)) % 10 != int(cas[-1])):
        return None, None, f"{cas} is not a valid CAS number. Check it for a typing mistake."
    ban = BANNED.get(_key(name)) or BANNED_CAS.get(cas)
    if ban:
        return None, ban, None
    by_name, by_cas = NAMES.get(_key(name)), NUMBERS.get(cas, [])
    if by_name and by_cas and by_name not in by_cas:
        return None, None, f"The name points to {by_name['label']} but CAS {cas} is {by_cas[0]['label']}. Ask the supplier which is right."
    if by_name:
        return by_name, None, f"CAS {cas} is not one listed for {by_name['label']}. Check it with the supplier." if cas and not by_cas else None
    if len(by_cas) > 1:
        return None, None, f"CAS {cas} is shared by {' and '.join(e['label'] for e in by_cas)}. Use the full ingredient name."
    return (by_cas[0] if by_cas else None), None, None


def _number(value, where, top=100):
    """Reads 0.5, "0,5", "0.5%" or "<0.01". For a range or a 'less than' figure, the highest value is used."""
    found = [value] if isinstance(value, (int, float)) and not isinstance(value, bool) else [float(x.replace(",", ".")) for x in re.findall(r"\d+(?:[.,]\d+)?", value)] if isinstance(value, str) and "ppm" not in value.lower() and re.fullmatch(r"[\s<≤]*\d+([.,]\d+)?\s*%?\s*((-|–|to)\s*\d+([.,]\d+)?\s*%?)?\s*", value) else []
    if not found or not math.isfinite(max(found)) or not 0 <= max(found) <= top:
        raise Problem(f"{where}: use a percentage from 0 to {top}")
    return max(found)


def _date(value):
    try:
        return date.fromisoformat(value) if value else None
    except (TypeError, ValueError):
        raise Problem("placed_on_market must look like 2027-01-31")


def split_label(text):
    """Splits an ingredient list on commas that are not inside a name such as 1,2-Hexanediol or in brackets."""
    text = re.sub(r"^\s*(ingredients?|inci)\s*:", "", str(text), flags=re.I)
    parts = re.split(r"[;•\n]|,(?!\d)(?![^()]*\))", text)
    return [p.strip(" .*") for p in parts if p.strip(" .*")]


def run(data):
    if not isinstance(data, dict):
        raise Problem("the input must be one JSON object")
    if data.get("type") not in ("leave-on", "rinse-off"):
        raise Problem("type must be leave-on or rinse-off")
    limit = LAW["leave_on"] if data["type"] == "leave-on" else LAW["rinse_off"]
    when, cutoff = _date(data.get("placed_on_market")), date.fromisoformat(LAW["placed_until"])
    warn, found, banned, unknown = [], {}, [], []
    supplied = data.get("fragrance_allergens") or []
    direct = data.get("ingredients") or []
    dose = _number(data["fragrance_percent"], "fragrance_percent") if data.get("fragrance_percent") is not None else None
    if supplied and dose is None:
        raise Problem("add fragrance_percent, the amount of fragrance in the finished product")
    if not supplied and not direct:
        raise Problem("add the supplier's allergen amounts under fragrance_allergens, or added oils under ingredients. A label alone is not enough")
    inside = []
    for item in direct:
        for part in item.get("contains") or []:
            whole = _number(item.get("percent"), f"{item.get('name')} percent")
            inside.append({**part, "percent": whole * _number(part.get("percent"), f"{part.get('name')} in {item.get('name')}") / 100, "inside": item.get("name")})
    for source, items in (("fragrance", supplied), ("ingredient", direct), ("inside", inside)):
        for item in items:
            name = str(item.get("name") or item.get("cas") or "").strip()
            field = "percent_in_fragrance" if source == "fragrance" else "percent"
            amount = _number(item.get(field), f"{name or 'an item'} {field}")
            share = amount * dose / 100 if source == "fragrance" else amount
            entry, ban, problem = identify(name, item.get("cas"))
            if problem:
                warn.append(f"{name}: {problem}")
            if ban and share == 0:
                continue  # supplier statements list banned substances to show they are absent
            if ban:
                banned.append({"name": ban["name"], "written_as": name, "annex_ii_entry": ban["ref"], "percent": round(share, 7)})
            elif entry:
                row = found.setdefault(entry["ref"], {"entry": entry, "percent": 0.0, "from": []})
                row["percent"] += share
                row["from"].append(f"{name} (in {item['inside']})" if source == "inside" else f"{name} ({source})")
            else:
                unknown.append(name)
    text = data.get("label")
    label = split_label(text) if text else None
    on_label = {}
    for token in label or []:
        entry, ban, _ = identify(token)
        if ban:
            if all(b["name"] != ban["name"] for b in banned):
                banned.append({"name": ban["name"], "written_as": token, "annex_ii_entry": ban["ref"], "percent": None})
        elif entry:
            on_label.setdefault(entry["ref"], []).append(token)
    rows, limits, absent = [], [], 0
    for ref, row in sorted(found.items(), key=lambda x: -x[1]["percent"]):
        entry, percent = row["entry"], round(row["percent"], 9)
        needed = percent > limit
        written = on_label.get(ref, [])
        if percent == 0 and not written:
            absent += 1
            continue
        # Where the law sets no group name, any of its listed names is accepted.
        accepted = [entry["label"]] if entry.get("fixed") else entry["names"]
        good = any(_key(w) == _key(a) for w in written for a in accepted)
        status = "not needed" if not needed else "must be listed" if label is None else "listed" if good else "wrong name" if written else "missing"
        grace = needed and entry["new"] and when is not None and when <= cutoff
        rows.append({"label_name": entry["label"], "annex_iii_entry": ref, "percent": percent, "status": status, "written_as": written, "from": row["from"],
                     "close_to_limit": abs(percent - limit) <= limit * .1, "new_rule": entry["new"], "older_stock": grace})
        for cap in entry.get("limits", []):
            if percent > cap["max"] and cap.get("only", data["type"]) == data["type"]:
                limits.append({"name": entry["label"], "percent": percent, "product_type": cap["for"], "max_percent": cap["max"], "applies_from": entry.get("limits_from")})
        if entry.get("note") and (needed or percent > min([c["max"] for c in entry.get("limits", [])] or [limit])):
            warn.append(f"{entry['label']}: {entry['note']}")
    extra = [" / ".join(t) for ref, t in on_label.items() if ref not in found]
    if extra:
        warn.append(f"On the label but not in the amounts you gave: {', '.join(extra)}. Ask the supplier, or check the label is for this formula.")
    if supplied and not any(_is_new(i) for i in supplied) and (when is None or when > cutoff):
        warn.append("The supplier's list has only allergens from the older rules. Ask for a statement that covers Regulation (EU) 2023/1545.")
    bare = [i.get("name") for i in direct if not i.get("contains") and re.search(r"\b(oil|extract|absolute|water)\b", str(i.get("name")), re.I)]
    if bare:
        warn.append(f"Plant oils and extracts can contain single allergens such as linalool and limonene, which count too. Ask for the breakdown of: {', '.join(bare)}.")
    if label is not None:
        keys = {_key(t) for t in label}
        if dose and not keys & {"parfum", "aroma", "parfum fragrance", "fragrance parfum", "aroma flavor", "aroma flavour"}:
            warn.append("The label needs the word Parfum (or Aroma). 'Fragrance' or 'Perfume' alone is not the EU term." if keys & {"fragrance", "perfume"} else "The label does not show Parfum or Aroma, which the EU requires when fragrance is added.")
    todo = [r for r in rows if r["status"] in ("missing", "wrong name", "must be listed")]
    hard = [r for r in todo if not r["older_stock"]]
    verdict = "stop: banned ingredient" if banned else "label needs changes" if label is not None and hard else "older stock: allowed for now" if label is not None and todo else "allergens to list" if todo else "no allergen changes found"
    result = {"product": data.get("product", ""), "type": data["type"], "limit_percent": limit, "verdict": verdict, "banned": banned, "rows": rows, "listed_at_zero": absent,
              "add_to_label": [r["label_name"] for r in todo if r["status"] != "wrong name"], "rename": [{"from": r["written_as"], "to": r["label_name"]} for r in todo if r["status"] == "wrong name"],
              "over_max_for": limits, "not_on_the_list": unknown, "warnings": list(dict.fromkeys(warn)), "law": LAW["source"], "law_checked": LAW["checked"]}
    if any(r["older_stock"] for r in todo):
        result["older_stock_note"] = f"Units placed on the EU market by {LAW['placed_until']} without the newer allergens can be sold until {LAW['sold_until']}. Units placed after that date cannot."
    if when is None:
        result["warnings"].append(f"No market date given, so the newer allergens are treated as required. That is right for units placed on the EU market after {LAW['placed_until']}.")
    return result


def _is_new(item):
    entry = identify(item.get("name", ""), item.get("cas"))[0]
    return bool(entry and entry["new"])


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", nargs="?", help="JSON file with the formula and label, or - to read from standard input")
    p.add_argument("--out", help="write a report to this new .html file")
    p.add_argument("--find", metavar="NAME", help="look up one ingredient name or CAS number")
    a = p.parse_args()
    if a.find:
        entry, ban, problem = identify(a.find, a.find if CAS.fullmatch(a.find.strip()) else "")
        print(json.dumps({"found": entry or ban, "banned": bool(ban), "problem": problem}, indent=1, ensure_ascii=False))
        return 0 if entry or ban else 1
    if not a.input:
        p.error("give an input file, or use --find")
    if a.out and Path(a.out).exists():
        p.error(f"{a.out} already exists, choose a new name")
    try:
        text = sys.stdin.read() if a.input == "-" else Path(a.input).read_text(encoding="utf-8-sig")
        result = run(json.loads(text))
    except (OSError, ValueError, AttributeError, Problem) as e:
        print(json.dumps({"error": str(e)}))
        return 2
    if a.out:
        from report import report
        Path(a.out).write_text(report(result), encoding="utf-8")
        result["report"] = a.out
    print(json.dumps(result, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
