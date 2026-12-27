"""Draws the comparison page for compare.py. Nothing is loaded from the web."""
import html

STATUS = {"not listed": ("Not on the label", "#1c6b45"), "maybe": ("Possibly", "#855400"), "contains": ("On the label", "#a3260f"), "can't tell": ("Can't tell", "#5a5470"), "no filter": ("", "#5a5470")}


def _avoid(r):
    e = html.escape
    if r["avoid_status"] == "can't tell":
        return "No ingredient list given."
    out = ""
    for c in r["avoid"]:
        word = "contains" if c["yes"] else "maybe" if c["maybe"] else "not listed"
        names = c["yes"] or c["maybe"]
        shown = ", ".join(names[:4]) + (f" and {len(names) - 4} more" if len(names) > 4 else "")
        out += f'<p><b style="color:{STATUS[word][1]}">{STATUS[word][0]}:</b> {e(c["avoid"])}{"<br><small>" + e(shown) + "</small>" if names else ""}</p>'
    return out


def _key(r):
    if not r["ingredient_count"]:
        return "No ingredient list given."
    e, out, done = html.escape, "", set()
    for k in r["key"]:
        if k["group"] in done or k["group"] == "Glycerin":
            continue
        done.add(k["group"])
        given = next((v for n, v in r["stated_percent"].items() if n.lower() in (k["group"].lower(), k["name"].lower())), None)
        detail = f"{given:g}% stated" if isinstance(given, (int, float)) else f"number {k['place']} of {r['ingredient_count']}" + (", probably 1% or less" if k["after_one_percent_marker"] else "")
        out += f"<p><b>{e(k['group'])}</b><br><small>{e(detail)}</small></p>"
    return out or "None that we track."


def page(result):
    e, money = html.escape, result["currency"]
    rank = {n: i for i, n in enumerate(result["order"])}
    items = sorted(result["products"], key=lambda r: rank.get(r["name"], 99))
    price = lambda r: f"<b class=big>{e(money)}{r['per_100']:.2f}</b> per 100 {r['per']}" if r["per_100"] is not None else "Not given"
    cards = ""
    for r in items:
        head = '<span class=own>You own this</span>' if r["owned"] else ""
        cards += (f'<article><h2>{e(r["name"])}</h2>{head}<div class=cell><h3>Price</h3><p>{price(r)}</p></div>'
                  + (f'<div class=cell><h3>Things you avoid</h3>{_avoid(r)}</div>' if result["avoiding"] else "")
                  + f'<div class=cell><h3>Key ingredients</h3>{_key(r)}</div></article>')
    pairs = "".join(f"<tr><td>{e(p['a'])} and {e(p['b'])}</td><td><b>{e(p['lists'].capitalize())}</b></td><td>{len(p['shared'])} shared: {e(', '.join(p['shared'][:5]))}{'…' if len(p['shared']) > 5 else ''}</td></tr>" for p in sorted(result["pairs"], key=lambda p: -p["score"]))
    over = "".join(f"<li><b>{e(o['group'])}:</b> {e(', '.join(o['products']))}</li>" for o in result["overlap"])
    seen = {c["note"]: c["avoid"] for r in result["products"] for c in r["avoid"] if c["note"]}
    notes = "".join(f"<li>{e(n)}</li>" for n in result["notes"]) + "".join(f"<li><b>{e(a.capitalize())}:</b> {e(n)}</li>" for n, a in seen.items())
    part = lambda title, body: f"<section><h2>{title}</h2>{body}</section>" if body else ""
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Skincare comparison</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#2a2340;font:16px/1.5 system-ui,sans-serif}}.wrap{{max-width:1180px;margin:auto;padding:32px max(3vw,16px)}}h1{{font-size:clamp(28px,4.5vw,42px);line-height:1.1;margin:0 0 6px;letter-spacing:-.02em}}h2{{font-size:20px;line-height:1.25;margin:0 0 8px}}h3{{font-size:14px;margin:0;color:#5a5470}}p{{margin:4px 0 8px}}small{{color:#5a5470}}
.cards{{display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));margin:24px 0 36px}}article{{background:#f3f1fa;border-radius:14px;padding:18px;overflow-wrap:anywhere}}.cell{{border-top:1px solid #d3cde6;padding-top:10px;margin-top:10px}}.big{{font-size:24px}}.own{{display:inline-block;background:#4b3b8f;color:#fff;border-radius:6px;padding:2px 8px;font-size:14px}}
section{{margin:0 0 28px}}table{{width:100%;border-collapse:collapse}}td{{border-top:1px solid #d3cde6;padding:10px 14px 10px 0;vertical-align:top}}ul{{margin:0;padding-left:20px}}li{{margin:6px 0}}footer{{color:#5a5470}}@media(max-width:600px){{td{{display:block;border:0;padding:0}}tr{{display:block;border-top:1px solid #d3cde6;padding:10px 0}}}}@media print{{article{{break-inside:avoid}}}}</style></head><body><div class=wrap><h1>Skincare comparison</h1><p>{"Avoiding: " + e(", ".join(result["avoiding"])) if result["avoiding"] else "No filter set"}</p>
<div class=cards>{cards}</div>{part("How alike are the ingredient lists?", f"<table>{pairs}</table>" if pairs else "")}{part("Already in products you own", f"<ul>{over}</ul>" if over else "")}{part("Good to know", f"<ul>{notes}</ul>" if notes else "")}<footer>Based only on the ingredient lists and prices given. Labels rarely show amounts, so similar lists do not mean the same results. “Not on the label” does not mean safe for you. Patch test, and check the pack before you buy.</footer></div></body></html>"""
