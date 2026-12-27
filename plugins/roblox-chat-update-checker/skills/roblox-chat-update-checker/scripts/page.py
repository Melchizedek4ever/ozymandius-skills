"""Draws the report for scan.py. Nothing is loaded from the web."""
import html

HEAD = {"breaks": ("{n} to change", "#a3260f"), "old": ("On the old chat system", "#a3260f"), "check": ("Nothing certain, some to check", "#855400"), "nothing found": ("Nothing found", "#1c6b45")}
STEPS = (("Now", "Testing is open. Nothing changes until you switch it on in Studio."),
         ("February 2027", "Every game will be switched over automatically, with a way to opt out until May."),
         ("May 2027", "Required for all games."))


def page(r, rules, name):
    e, n = html.escape, r["counts"]
    word, colour = HEAD[r["result"]]
    lead = {"breaks": "These lines rely on chat features that Roblox is removing.", "old": "Move to TextChatService first, then scan again.",
            "check": "No line surely breaks. Look at the ones below yourself.", "nothing found": "No affected code was found in the scripts we could read. Test in Studio to be sure."}[r["result"]]

    def group(key):
        level, title, happens, todo = rules[key]
        rows = [f for f in r["findings"] if f["rule"] == key]
        if not rows:
            return ""
        tag = lambda f: ("<span class=tag>add-on</span>" if f["addon"] else "") + ("<span class=tag>off</span>" if f["off"] else "")
        line = lambda f: f"<tr><td>{e(f['script'])}{tag(f)}<td>{f['line']}<td><code>{e(f['code'])}</code></tr>"
        table = lambda fs: "<table><thead><tr><th>Script<th>Line<th>Code</tr></thead><tbody>" + "".join(map(line, fs)) + "</tbody></table>"
        more = f"<details><summary>Show {len(rows) - 12} more</summary>{table(rows[12:])}</details>" if len(rows) > 12 else ""
        return f"<div class='rule {level}'><h3>{title} <span class=num>{len(rows)}</span></h3><p>{happens}</p><p><b>What to do:</b> {todo}</p>{table(rows[:12])}{more}</div>"

    def section(level, title, text=""):
        body = "".join(group(k) for k in rules if rules[k][0] == level)
        return f"<section><h2>{title}</h2>{'<p>' + text + '</p>' if text else ''}{body}</section>" if body else ""

    steps = "".join(f"<li><b>{a}</b><span>{b}</span></li>" for a, b in STEPS)
    commands = f"<section><h2>Chat commands spotted</h2><p>Each one needs its own TextChatCommand. Some may be ordinary text, and commands without a symbol in front are not listed.</p><p class=cmds>{' '.join(f'<code>{e(c)}</code>' for c in r['commands_spotted'][:80])}</p></section>" if r["commands_spotted"] else ""
    notes = f"<section class=notes><h2>Read this first</h2><ul>{''.join(f'<li>{e(x)}</li>' for x in r['notes'])}</ul></section>" if r["notes"] else ""
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Roblox chat update check</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#1b2430;font:16px/1.5 system-ui,sans-serif}}.wrap{{max-width:1040px;margin:auto;padding:32px max(3vw,16px)}}h1{{font-size:clamp(28px,4.5vw,42px);line-height:1.1;margin:0 0 6px;letter-spacing:-.02em}}h2{{font-size:22px;line-height:1.25;margin:0 0 8px}}h3{{font-size:18px;margin:0 0 4px}}p{{margin:4px 0 8px}}
.top{{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:32px;margin:26px 0 34px;align-items:start}}.big{{font-size:32px;font-weight:700;line-height:1.15;margin:0 0 6px;color:{colour}}}ol{{list-style:none;margin:0;padding:0}}ol li{{display:grid;grid-template-columns:130px 1fr;gap:14px;padding:9px 0;border-top:1px solid #d3d9e2}}ol li:first-child{{border:0;padding-top:4px}}
section{{margin:0 0 36px;overflow-wrap:anywhere}}.rule{{background:#f3f5f9;border-radius:12px;padding:16px 18px;margin:14px 0}}.num{{display:inline-block;min-width:26px;text-align:center;border-radius:13px;padding:0 8px;font-size:15px;color:#fff;background:#855400}}.breaks .num,.old .num{{background:#a3260f}}
table{{width:100%;border-collapse:collapse;margin-top:10px;font-size:15px}}th{{text-align:left}}td,th{{border-top:1px solid #d3d9e2;padding:7px 12px 7px 0;vertical-align:top}}td:first-child{{width:34%}}td:nth-child(2){{width:52px}}code{{font:14px/1.45 ui-monospace,Consolas,monospace}}.cmds code{{display:inline-block;background:#e4e9f2;border-radius:6px;padding:2px 8px;margin:3px 2px}}.tag{{display:inline-block;background:#3d4c63;color:#fff;border-radius:5px;padding:0 7px;font-size:14px;margin-left:6px}}summary{{cursor:pointer;margin-top:10px;font-weight:600}}ul{{margin:0;padding-left:22px}}li{{margin:5px 0}}ol li{{margin:0}}footer{{color:#4a5668;border-top:1px solid #d3d9e2;padding-top:14px}}
@media(max-width:680px){{.top{{grid-template-columns:1fr;gap:18px}}ol li{{grid-template-columns:108px 1fr}}}}@media print{{.rule{{break-inside:avoid}}}}</style></head><body><div class=wrap><h1>Is this game ready for Roblox’s new chat?</h1><p>{e(name)}, {r['scripts_read']} script{'' if r['scripts_read'] == 1 else 's'} read</p>
<div class=top><div><p class=big>{word.format(n=str(n['breaks']) + (' line' if n['breaks'] == 1 else ' lines'))}</p><p>{lead}</p>{f"<p>{n['check']} more to check by hand.</p>" if n['check'] and r['result'] != 'check' else ''}</div><ol>{steps}</ol></div>
{notes}{section("breaks", "What will break")}{section("old", "Old chat system")}{commands}{section("check", "Check these yourself", "The scan cannot tell whether these are a problem.")}
<footer>Rules and dates are from Roblox’s chat documentation and its October 2026 announcement, read on 27 December 2026. Roblox is still changing the plan. This reads code and cannot see how the game behaves, so it does not show that a game follows Roblox’s rules or will avoid moderation. Not made or endorsed by Roblox.</footer></div></body></html>"""
