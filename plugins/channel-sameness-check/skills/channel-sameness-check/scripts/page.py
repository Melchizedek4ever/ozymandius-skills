"""Draws the report for check.py. Nothing is loaded from the web."""
import base64, html, io, pathlib

LEVEL = {"high": ("A lot alike", "#a3260f"), "some": ("Some alike", "#855400"), "low": ("Mostly different", "#1c6b45"), "not checked": ("Not checked", "#4d5a6b")}


def _image(path):
    try:
        from PIL import Image
        im = Image.open(path).convert("RGB")
        im.thumbnail((240, 240))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=78)
        return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    except Exception:
        return ""


def page(r, videos, base):
    e, base = html.escape, pathlib.Path(base)
    name = lambda i: f"{i + 1}. {e(videos[i]['title'])}"
    s, t, k = r["scripts"], r["titles"], r["thumbnails"]

    def card(title, part, text):
        word, colour = LEVEL[part["level"]]
        return f'<article><h2>{title}</h2><p class=big style="color:{colour}">{word}</p><p>{text}</p></article>'
    say = lambda part, what: f"{len(part['alike'])} of {part['checked']} {what}"
    cards = (card("Scripts", s, say(s, "share a quarter or more of their wording with another video.") if s["level"] != "not checked" else "Add at least 3 scripts or caption files.")
             + card("Titles", t, say(t, "follow a pattern used 3 or more times."))
             + card("Thumbnails", k, say(k, "look very close to another one.") if k["level"] != "not checked" else "Add at least 3 thumbnails, and install Pillow."))

    first = ""
    for n in r["look_at_first"]:
        v = r["videos"][n - 1]
        tags = "".join(f"<span class=tag>{w}</span>" for w, on in (("Newest", v["newest"]), ("Most viewed", v["most_viewed"]), ("Planned", v["planned"])) if on)
        first += f"<li><b>{e(v['title'])}</b> {tags}<br>Repeats in: {e(', '.join(v['repeats_in']))}</li>"

    show = lambda parts: "".join(f"<mark>{e(x)}</mark>" if same else e(x) for x, same in parts)
    examples = ""
    for x in s["examples"]:
        rows = "".join(f"<div class=two><p>{show(p['a'])}</p><p>{show(p['b'])}</p></div>" for p in x["passages"])
        if rows:
            examples += f"<h3>{x['percent']}% shared wording</h3><div class='two head'><p>{name(x['a'])}</p><p>{name(x['b'])}</p></div>{rows}"

    patterns = "".join(f"<li><b>{e(g['pattern'])}</b><br>{'<br>'.join(name(i) for i in g['videos'])}</li>" for g in t["groups"])
    looks = ""
    for g in k["groups"]:
        pics = "".join(f'<figure><img src="{src}" alt=""><figcaption>{name(i)}</figcaption></figure>' for i in g[:8] if (src := _image(base / videos[i]["thumbnail"])))
        looks += f"<div class=pics>{pics}</div>"
    table = "".join(f"<tr><td>{v['number']}</td><td>{e(v['title'])}</td><td>{str(v['closest_percent']) + '% with video ' + str(v['closest']) if v['closest'] else 'Under 10%' if v['closest_percent'] is not None else 'No script'}</td><td>{e(', '.join(v['repeats_in'])) or 'Nothing flagged'}</td></tr>" for v in r["videos"])
    bullets = lambda items: "<ul>" + "".join(f"<li>{e(str(x))}</li>" for x in items) + "</ul>" if items else ""
    notes = list(r["notes"])
    if s["same_intro_words"] >= 5:
        notes.append(f"Some videos share an identical intro or outro of up to {s['same_intro_words']} words. YouTube allows this, so it was not counted.")
    part = lambda title, body, lead="": f"<section><h2>{title}</h2>{'<p>' + lead + '</p>' if lead else ''}{body}</section>" if body else ""
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Channel sameness check</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#fff;color:#16283c;font:16px/1.5 system-ui,sans-serif}}.wrap{{max-width:1080px;margin:auto;padding:32px max(3vw,16px)}}h1{{font-size:clamp(28px,4.5vw,42px);line-height:1.1;margin:0 0 6px;letter-spacing:-.02em}}h2{{font-size:20px;line-height:1.25;margin:0 0 8px}}h3{{font-size:16px;margin:20px 0 6px}}p{{margin:4px 0 8px}}
.cards{{display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));margin:24px 0 36px}}article{{background:#e9f2f5;border-radius:14px;padding:18px}}.big{{font-size:24px;font-weight:700;line-height:1.2}}.tag{{display:inline-block;background:#0f5c6e;color:#fff;border-radius:6px;padding:1px 8px;font-size:14px;margin-left:4px}}
section{{margin:0 0 34px;overflow-wrap:anywhere}}.two{{display:grid;grid-template-columns:1fr 1fr;gap:20px;border-top:1px solid #c3d5dc;padding:8px 0}}.head{{font-weight:700;border:0}}mark{{background:#ffe08a;color:inherit}}.pics{{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin:10px 0 22px}}figure{{margin:0}}img{{width:100%;border-radius:8px;display:block}}figcaption{{font-size:14px;margin-top:4px}}
table{{width:100%;border-collapse:collapse}}th{{text-align:left}}td,th{{border-top:1px solid #c3d5dc;padding:8px 14px 8px 0;vertical-align:top}}ul,ol{{margin:0;padding-left:22px}}li{{margin:8px 0}}footer{{color:#4d5a6b}}@media(max-width:600px){{.two{{grid-template-columns:1fr;gap:4px}}td,th{{padding-right:8px}}}}@media print{{article,.two{{break-inside:avoid}}}}</style></head><body><div class=wrap><h1>How alike are your videos?</h1><p>{e(r['channel']) + ', ' if r['channel'] else ''}{len(r['videos'])} videos compared with each other</p>
<div class=cards>{cards}</div>{part("Change these first", f"<ol>{first}</ol>" if first else "", "Most repeated first. YouTube says reviewers may focus on your newest and most viewed videos.")}{part("Wording that repeats", examples, "Highlighted words are the same in both scripts.")}{part("Title patterns", f"<ul>{patterns}</ul>" if patterns else "")}{part("Thumbnails that look close", looks, "A consistent style is fine. Check whether a viewer could tell these videos apart.")}{part("From reading the scripts", bullets(r["reading"]), "This part is your AI assistant’s opinion. It was not measured.")}{part("Every video", f"<table><thead><tr><th>#<th>Video<th>Closest script<th>Repeats in</tr></thead><tbody>{table}</tbody></table>")}{part("Good to know", bullets(notes))}<footer>This measures repetition with our own cut-offs. YouTube has not published any, and its reviewers judge things this cannot, such as original insight and reused clips. It does not predict whether a channel will be approved. Not made or endorsed by YouTube.</footer></div></body></html>"""
