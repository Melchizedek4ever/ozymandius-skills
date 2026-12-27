"""Draws the fact sheet for geo.py read. Nothing is loaded from the web."""
import html


def page(r):
    e = html.escape

    def link(s):
        ok = str(s["link"] or "").startswith(("https://", "http://"))
        where = f'<br><a href="{e(s["link"])}" rel="noopener noreferrer">{e(s["link"])}</a>' if ok else f"<br>{e(s['link'])}" if s["link"] else "<br>No link given"
        return f"<li>{e(s['title'])}{where}</li>"
    body = ""
    for n, x in enumerate(r["entries"], 1):
        flags = "".join(f"<li>{e(f)}</li>" for f in x["flags"])
        rows = "".join(f"<div class=f><dt>{e(k)}</dt><dd>{e('; '.join(v[:12]))}{f' and {len(v) - 12} more' if len(v) > 12 else ''}</dd></div>" for k, v in x["facts"].items())
        src = "".join(map(link, x["sources"]))
        about = ", ".join(x["types"]) + (f". Updated {x['last_updated']}" if x["last_updated"] else "")
        body += f"<section><h2>{str(n) + '. ' if len(r['entries']) > 1 else ''}{e(x['name'] or 'No name')}</h2><p class=q>{e(about)}</p>" + (f"<ul class=w>{flags}</ul>" if flags else "") + f"<dl>{rows}</dl>" + (f"<h3>Sources</h3><ul>{src}</ul>" if src else "") + f'<p><a href="{e(x["geo_link"])}" rel="noopener noreferrer">See it in Geo</a></p></section>'
    diff = "".join(f"<li><b>{e(d['field'])}</b>: " + ". ".join(f"{e(k.capitalize())} says {e('; '.join(v))}" for k, v in d["values"].items()) + "</li>" for d in r["where_entries_differ"])
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Facts from Geo</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#16241f;font:16px/1.5 system-ui,sans-serif}}.wrap{{max-width:960px;margin:auto;padding:32px max(3vw,16px);overflow-wrap:anywhere}}h1{{font-size:clamp(28px,4.5vw,40px);line-height:1.1;margin:0 0 24px;letter-spacing:-.02em}}h2{{font-size:24px;line-height:1.2;margin:0}}h3{{font-size:16px;margin:16px 0 4px}}p{{margin:4px 0 12px}}.q,footer{{color:#50615a}}a{{color:#0b5f46}}
section{{margin:0 0 40px}}dl{{margin:0}}.f{{display:grid;grid-template-columns:200px 1fr;gap:16px;border-top:1px solid #cfdcd6;padding:8px 0}}dt{{font-weight:600}}dd{{margin:0}}ul{{margin:4px 0 12px;padding-left:20px}}li{{margin:4px 0}}.w{{background:#fff1d6;border-radius:12px;padding:12px 16px 12px 36px;margin:12px 0}}@media(max-width:600px){{.f{{grid-template-columns:1fr;gap:0}}}}@media print{{.f{{break-inside:avoid}}}}</style></head><body><div class=wrap><h1>Facts from Geo</h1>{body}{"<section><h2>Where the entries differ</h2><ul>" + diff + "</ul></section>" if diff else ""}<footer>Written by contributors to the Geo knowledge graph. Open the source before you rely on a fact. Not made or endorsed by Geo.</footer></div></body></html>"""
