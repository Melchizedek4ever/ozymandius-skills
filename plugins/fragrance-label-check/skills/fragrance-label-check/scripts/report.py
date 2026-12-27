"""Draws the report page for check.py. Nothing is loaded from the web."""
import html
import math

STATUS = {"missing": ("Add to label", "#a3260f"), "wrong name": ("Change the name", "#a3260f"), "must be listed": ("Must be listed", "#a3260f"), "listed": ("Listed", "#1c6b45"), "not needed": ("Not needed", "#55615a")}


def _pct(value):
    return f"{value:.6f}".rstrip("0").rstrip(".") + "%"


def _meter(percent, limit):
    """Log scale from 1/100 of the limit to 1,000 times it. The line marks the limit."""
    x = lambda v: round(min(max((math.log10(max(v, 1e-12) / limit) + 2) / 5, .01), 1) * 200, 1)
    return f'<svg viewBox="0 0 200 14" preserveAspectRatio="none" aria-hidden="true"><rect y="4" width="200" height="6" rx="3" fill="#e4ebe6"/><rect y="4" width="{x(percent)}" height="6" rx="3" fill="{"#d9822b" if percent > limit else "#7fa08d"}"/><path d="M{x(limit)} 0v14" stroke="#12352a" stroke-width="2"/></svg>'


def report(r):
    e = html.escape
    rows = ""
    for x in r["rows"]:
        word, color = STATUS[x["status"]]
        if x["older_stock"] and x["status"] != "listed":
            word, color = "Older stock: allowed for now", "#7a5200"
        extra = f"<br><small>Label says {e(', '.join(x['written_as']))}</small>" if x["status"] == "wrong name" else ""
        extra += "<br><small>Close to the limit</small>" if x["close_to_limit"] else ""
        rows += f'<tr><td><b>{e(x["label_name"])}</b>{extra}</td><td class=p>{_pct(x["percent"])}{_meter(x["percent"], r["limit_percent"])}</td><td style="color:{color};font-weight:600">{word}</td></tr>'
    stop = "".join(f"<li><b>{e(b['name'])}</b> is banned in EU cosmetics (Annex II, entry {b['annex_ii_entry']}).</li>" for b in r["banned"])
    caps = ""
    for name in dict.fromkeys(c["name"] for c in r["over_max_for"]):
        mine = [c for c in r["over_max_for"] if c["name"] == name]
        start = f" New units must meet these from {mine[0]['applies_from']}." if mine[0]["applies_from"] else ""
        caps += f"<p><b>{e(name)}</b> is at {_pct(mine[0]['percent'])}.{start}</p><ul>" + "".join(f"<li>{e(c['product_type'])}: {_pct(c['max_percent'])}</li>" for c in mine) + "</ul>"
    notes = "".join(f"<li>{e(w)}</li>" for w in ([r["older_stock_note"]] if r.get("older_stock_note") else []) + r["warnings"])
    unknown = f"<p>Not on the EU list, or spelled differently: {e(', '.join(r['not_on_the_list']))}.</p>" if r["not_on_the_list"] else ""
    fix = ""
    if r["add_to_label"]:
        fix += f"<p><b>Add:</b> {e(', '.join(r['add_to_label']))}</p>"
    if r["rename"]:
        fix += "".join(f"<p><b>Rename:</b> {e(', '.join(x['from']))} to {e(x['to'])}</p>" for x in r["rename"])
    part = lambda title, body: f"<section><h2>{title}</h2>{body}</section>" if body else ""
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>EU fragrance allergen check</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#12352a;font:16px/1.5 system-ui,sans-serif}}header{{background:#12352a;color:#fff;padding:32px max(4vw,16px,calc(50vw - 480px))}}h1{{font-size:clamp(26px,4vw,38px);line-height:1.15;margin:0 0 6px}}header p{{margin:0;color:#dbe8e0}}
main{{max-width:1000px;margin:auto;padding:24px max(2vw,16px)}}section{{margin:0 0 28px}}h2{{font-size:20px;margin:0 0 8px}}p{{margin:6px 0}}table{{width:100%;border-collapse:collapse}}th{{text-align:left;color:#55615a;font-size:14px}}td,th{{padding:10px 12px 10px 0;border-bottom:1px solid #d5dfd9;vertical-align:top}}.p{{width:32%;font-variant-numeric:tabular-nums}}svg{{display:block;width:100%;height:14px;margin-top:4px}}small{{color:#55615a}}li{{margin:6px 0}}ul{{margin:0;padding-left:20px}}
footer{{max-width:1000px;margin:auto;padding:0 max(2vw,16px) 32px;color:#55615a}}@media(max-width:560px){{td,th{{padding-right:8px;font-size:15px}}td{{overflow-wrap:anywhere}}}}</style></head><body><header><h1>{e(r["verdict"][0].upper() + r["verdict"][1:])}</h1><p>{e(r["product"] or "Product")}, {e(r["type"])}. Allergens must be listed above {_pct(r["limit_percent"])}.</p></header><main>
{part("Stop", f"<ul>{stop}</ul>" if stop else "")}{part("Fix the label", fix)}{part("Allergens in the finished product", f"<table><tr><th>Name for the label</th><th>Amount (line marks the limit)</th><th>Result</th></tr>{rows}</table>{unknown}" if rows or unknown else "")}{part("Too much for some product types", f"<p>These maximums apply only if your product is the type shown.</p>{caps}" if caps else "")}{part("Check these", f"<ul>{notes}</ul>" if notes else "")}</main><footer>Based on {e(r["law"])}, checked {e(r["law_checked"])}. This checks fragrance allergen labelling only. It does not replace a safety assessment or legal advice.</footer></body></html>"""
