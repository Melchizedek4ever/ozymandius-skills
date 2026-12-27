"""Draws the comparison page for fit.py. No scripts, fonts or images are loaded from the web."""
import html

COLOR = {"fits": "#1d7a4f", "snug": "#9a5b00", "tight": "#b3261e", "slightly loose": "#9a5b00", "loose": "#b3261e"}


def bar(part):
    """A strip of measuring tape: the size is the yellow band, the person is the black line."""
    low, high = part["suits_cm"]
    aim = part["yours_cm"]
    start, end = min(low, aim) - 5, max(high, aim) + 5
    x = lambda v: round((v - start) / (end - start) * 300, 1)
    ticks = "".join(f'<path d="M{x(v)} 6v{9 if v % 5 else 16}" stroke="#1b2a4a55"/>' for v in range(int(start) + 1, int(end) + 1))
    width = max(x(high) - x(low), 4)
    label = html.escape(f"{part['area']}: yours {aim:g} cm, size suits {low:g} to {high:g} cm, {part['result']}", True)
    return (f'<svg viewBox="0 0 300 40" role="img" aria-label="{label}"><rect y="6" width="300" height="28" rx="4" fill="#eef1f7"/>{ticks}'
            f'<rect x="{x(low)}" y="6" width="{width}" height="28" fill="#ffc93c" fill-opacity=".85"/><path d="M{x(aim)} 1v38" stroke="#111a30" stroke-width="3"/></svg>')


def page(result):
    e, cards = html.escape, ""
    for r in result["results"]:
        size = r["size"] or "–"
        rows = ""
        for p in r.get("parts", []):
            rows += (f'<div class=row><div class=lab><b>{p["area"].capitalize()}</b><span style="color:{COLOR[p["result"]]}">{p["result"].capitalize()}</span></div>'
                     f'{bar(p)}<small>Yours {p["yours_cm"]:g} cm. Suits {p["suits_cm"][0]:g}–{p["suits_cm"][1]:g} cm.</small></div>')
        extra = [r.get("tip", "")] + r.get("lengths", []) + r["chart_notes"]
        if r.get("also"):
            extra.insert(0, f"Also consider {r['also']['size']}. {r['also']['note']}")
        if r["missing"] and r["verdict"] != "can't tell":
            extra.append(f"Not checked: {', '.join(r['missing'])}.")
        notes = "".join(f"<p class=n>{e(x)}</p>" for x in extra if x)
        head = f'<p class=size>{e(size)}</p>' if r["size"] else ""
        cards += (f'<article><header><div><h2>{e(r["brand"])}</h2><p>{e(r["item"])}</p></div>{head}</header>'
                  f'<p class=v>{e(r["verdict"][0].upper() + r["verdict"][1:])}</p><p>{e(r["why"])}</p>{rows}{notes}</article>')
    top = "".join(f"<p>{e(n)}</p>" for n in result["notes"])
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Will it fit?</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#1b2a4a;font:16px/1.5 system-ui,sans-serif}}main,.top{{max-width:1180px;margin:auto;padding:24px max(3vw,16px)}}.top{{padding-top:36px;padding-bottom:0}}h1{{font-size:clamp(30px,5vw,44px);line-height:1.1;margin:0;letter-spacing:-.02em}}
main{{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));align-items:start}}article{{border:1px solid #cfd6e4;border-radius:12px;padding:18px}}header{{display:flex;justify-content:space-between;gap:12px;align-items:start}}h2{{font-size:20px;line-height:1.25;margin:0}}header p{{margin:0;color:#52607d}}
.size{{background:#1b2a4a;color:#fff;border-radius:8px;font-weight:700;font-size:26px;line-height:1.1;padding:8px 14px;white-space:nowrap}}header .size{{color:#fff}}.v{{font-weight:700;margin:12px 0 0}}.v+p{{margin:0 0 12px}}.row{{margin:12px 0}}.lab{{display:flex;justify-content:space-between}}.lab span{{font-weight:600}}svg{{display:block;width:100%;height:auto}}small{{color:#52607d}}.n{{margin:8px 0 0;padding-top:8px;border-top:1px solid #e3e8f1}}
footer{{max-width:1180px;margin:auto;padding:0 max(3vw,16px) 32px;color:#52607d}}@media print{{article{{break-inside:avoid}}}}</style></head><body><div class=top><h1>Will it fit?</h1><p>{e(result["garment"].capitalize())}, {e(result["fit"])} fit. The yellow band is who the size suits. The dark line is you.</p>{top}</div><main>{cards}</main><footer>Based on the numbers in each size chart. Cut, fabric and age of the garment also change the fit.</footer></body></html>"""
