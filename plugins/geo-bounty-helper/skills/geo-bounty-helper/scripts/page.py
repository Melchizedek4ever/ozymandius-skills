"""Draws the report for check.py. Nothing is loaded from the web."""
import html

WORD = {"fix": ("Fix", "#a3260f"), "look": ("Look again", "#855400"), "ok": ("Nothing found", "#1c6b45")}


def page(r, title):
    e = html.escape
    rows = ""
    for x in sorted(r["results"], key=lambda x: ("fix", "look", "ok").index(x["status"])):
        word, colour = WORD[x["status"]]
        points = "".join(f"<li>{e(t)}</li>" for t in x["fix"] + x["look"])
        rows += f'<div class=item><p class=st style="color:{colour}">{word}</p><div><h3>{x["number"]}. {e(x["name"])}</h3>{"<ul>" + points + "</ul>" if points else ""}</div></div>'
    card = lambda n, text, key: f'<article><p class=big style="color:{WORD[key][1]}">{n}</p><p>{text}</p></article>'
    part = lambda head, body: f"<section><h2>{head}</h2><ul>{body}</ul></section>" if body else ""
    shared = "".join(f"<li>{e(s['url'])}<br>Used for {len(s['items'])} items: {', '.join(map(str, s['items']))}</li>" for s in r["shared_sources"])
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bounty draft check</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#1d2433;font:16px/1.5 system-ui,sans-serif}}.wrap{{max-width:1000px;margin:auto;padding:32px max(3vw,16px);overflow-wrap:anywhere}}h1{{font-size:clamp(28px,4.5vw,42px);line-height:1.1;margin:0 0 6px;letter-spacing:-.02em}}h2{{font-size:20px;line-height:1.25;margin:0 0 8px}}h3{{font-size:16px;margin:0}}p{{margin:0 0 4px}}
.cards{{display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));margin:24px 0 32px}}article{{background:#eef0f8;border-radius:14px;padding:16px 18px}}.big{{font-size:34px;font-weight:700;line-height:1.1}}.item{{display:grid;grid-template-columns:130px 1fr;gap:16px;border-top:1px solid #cdd2e4;padding:12px 0}}.st{{font-weight:700}}ul{{margin:4px 0 0;padding-left:20px}}li{{margin:4px 0}}section{{margin:0 0 32px}}footer{{color:#525b70}}@media(max-width:600px){{.item{{grid-template-columns:1fr;gap:2px}}}}@media print{{.item{{break-inside:avoid}}}}</style></head><body><div class=wrap><h1>Is this draft ready to submit?</h1><p>{e(title)}, {r['items']} items checked</p>
<div class=cards>{card(r['to_fix'], "to fix", "fix")}{card(r['to_look_at'], "to look at again", "look")}{card(r['nothing_found'], "with nothing found", "ok")}</div>{part("Good to know", "".join(f"<li>{e(n)}</li>" for n in r["notes"]))}<section><h2>Every item</h2>{rows}</section>{part("One source, many items", shared)}<footer>This looks for names, numbers and missing fields. It cannot tell whether a source supports a claim, so read each source. It does not check what is already in Geo, and it does not predict Geo's decision. Not made or endorsed by Geo.</footer></div></body></html>"""
