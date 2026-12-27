"""Draws the report for scan.py. Nothing is loaded from the web."""
import html, pathlib
from rules import RULES

CSS = """*{box-sizing:border-box}body{margin:0;background:#fff;color:#1d2433;font:17px/1.55 system-ui,sans-serif}.w{max-width:1040px;margin:auto;padding:36px max(3vw,16px)}h1{font-size:clamp(30px,4.6vw,44px);line-height:1.1;letter-spacing:-.02em;margin:0 0 10px;max-width:32ch}h2{font-size:24px;line-height:1.25;margin:0;overflow-wrap:anywhere}h4{font-size:19px;margin:0 0 2px}p{margin:4px 0 8px;max-width:75ch}
.sum{width:100%;border-collapse:collapse;margin:26px 0 8px}th{text-align:left;font-weight:600}td,th{border-top:1px solid #cfd5e1;padding:9px 14px 9px 0;vertical-align:top;overflow-wrap:anywhere}thead th{border:0}.sum td:nth-child(n+2),.sum th:nth-child(n+2){width:110px}a{color:#1746a2}
section{margin:44px 0 0;padding-top:26px;border-top:3px solid #1d2433}.kind{margin:26px 0 4px;font-size:20px;font-weight:700}.r{background:#f2f4f9;border-radius:12px;padding:18px 20px;margin:12px 0}.fix h4 span,.look h4 span{display:inline-block;min-width:28px;text-align:center;border-radius:14px;padding:0 9px;font-size:16px;color:#fff;background:#6b4a00}.fix h4 span{background:#a01c3a}
ul{margin:10px 0 0;padding:0;list-style:none}li{border-top:1px solid #cfd5e1;padding:7px 0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.5fr);gap:18px;overflow-wrap:anywhere}details{margin-top:8px}summary{cursor:pointer;font-weight:600}.sw{display:inline-block;padding:1px 12px;border-radius:5px;border:1px solid #cfd5e1;font-weight:600}footer{margin-top:44px;padding-top:16px;border-top:1px solid #cfd5e1;color:#444e63}
@media(max-width:640px){li{grid-template-columns:1fr;gap:2px}.sum td:nth-child(n+2),.sum th:nth-child(n+2){width:72px}}@media print{.r{break-inside:avoid}}"""


def plural(n, one, many=None):
    return f"{n} {one if n == 1 else many or one + 's'}"


def page(files, skipped):
    e, name = html.escape, lambda f: pathlib.Path(f["file"]).name
    fix, look = (sum(f.get(k, 0) for f in files) for k in ("fix", "look"))
    head = f"{plural(fix, 'thing')} to fix" + (f" and {look} to look at" if look else "") if fix else f"{plural(look, 'thing')} to look at" if look else "Nothing found"
    done = [f for f in files if "results" in f]

    def line(i):
        what = e(i.get("what", ""))
        if "colours" in i:
            fg, bg = map(e, i["colours"])
            what = f"<span class=sw style='color:#{fg};background:#{bg}' aria-hidden=true>Sample</span> {fg} on {bg} is {i['ratio']} to 1 and needs {i['needs']} to 1. “{what}”"
        return f"<li><span>{e(i['where'])}</span><span>{what}</span></li>"

    def block(f, key):
        rows = [line(i) for i in f["results"] if i["rule"] == key]
        if not rows:
            return ""
        level, title, who, how = RULES[key]
        more = f"<details><summary>Show {len(rows) - 10} more</summary><ul>{''.join(rows[10:])}</ul></details>" if len(rows) > 10 else ""
        return f"<div class='r {level}'><h4>{title} <span>{len(rows)}</span></h4><p>{who}</p><p><b>How to fix it:</b> {e(how)}</p><ul>{''.join(rows[:10])}</ul>{more}</div>"

    def section(n, f):
        if "results" not in f:
            return f"<section id=f{n}><h2>{e(name(f))}</h2><p>Not checked. {e(f['not_checked'])}</p></section>"
        body = "".join(f"<h3 class=kind>{t}</h3>{b}" for lv, t in (("fix", "Fix these"), ("look", "Look at these yourself"))
                       if (b := "".join(block(f, k) for k in RULES if RULES[k][0] == lv)))
        return f"<section id=f{n}><h2>{e(name(f))}</h2>{body or '<p>None of these checks found a problem. Look at the reading order and picture descriptions yourself.</p>'}</section>"

    table = "".join(f"<tr><td><a href='#f{n}'>{e(name(f))}</a><td>{f.get('fix', 'Not checked')}<td>{f.get('look', '')}</tr>" for n, f in enumerate(files)) if len(files) > 1 else ""
    other = f"<p>Not checked, because this reads only Word and PowerPoint: {e(', '.join(pathlib.Path(s).name for s in skipped[:12]))}{f' and {len(skipped) - 12} more' if len(skipped) > 12 else ''}.</p>" if skipped else ""
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Accessibility check</title><style>{CSS}</style></head><body><main class=w>
<h1>{head}</h1><p>In {plural(len(done), 'Word or PowerPoint file')}. “Fix” means a known barrier. “Look” means a person has to decide.</p>
{f"<table class=sum><thead><tr><th>File<th>Fix<th>Look</tr></thead><tbody>{table}</tbody></table>" if table else ""}{other}{''.join(section(n, f) for n, f in enumerate(files))}
<footer>This finds common barriers. It cannot judge whether a description is right, whether the words are clear, or whether a file meets the law. Also run Review > Check Accessibility in Office, and try the file with a screen reader if you can.</footer></main></body></html>"""
