#!/usr/bin/env python3
"""Gets a channel's 15 newest videos (title, date, views, thumbnail) from YouTube's public feed. No sign-in.

python3 feed.py UCxxxxxxxxxxxxxxxxxxxxxx --out my-channel

This is the only script here that goes online. It contacts youtube.com and i.ytimg.com.
"""
import argparse, json, pathlib, re, sys, urllib.error, urllib.request
import xml.etree.ElementTree as ET

NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015", "m": "http://search.yahoo.com/mrss/"}


def channel_id(text):
    found = re.search(r"(?<![\w-])UC[\w-]{22}(?![\w-])", text)
    if not found:
        raise ValueError("That is not a channel ID. On your channel page choose more > Share channel > Copy channel ID. It starts with UC.")
    return found[0]


def parse(xml):
    root, out = ET.fromstring(xml), []
    for e in root.findall("a:entry", NS):
        vid = e.findtext("yt:videoId", "", NS)
        if not re.fullmatch(r"[\w-]{11}", vid):
            continue
        link, views = e.find("a:link", NS), e.find("m:group/m:community/m:statistics", NS)
        out.append({"id": vid, "title": e.findtext("a:title", "", NS), "published": e.findtext("a:published", "", NS)[:10],
                    "views": int(views.get("views", 0)) if views is not None else None, "short": link is not None and "/shorts/" in link.get("href", "")})
    return {"channel": root.findtext("a:title", "", NS), "videos": out}


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "channel-sameness-check/1.0"}), timeout=20) as r:
        return r.read(5_000_000)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("channel", help="channel ID, or a link that contains it")
    p.add_argument("--out", default="my-channel", help="folder to create")
    a = p.parse_args()
    try:
        data = parse(get("https://www.youtube.com/feeds/videos.xml?channel_id=" + channel_id(a.channel)))
    except urllib.error.HTTPError as err:
        sys.exit(f"Error: YouTube answered {err.code}. Check the channel ID, or try again later.")
    except (OSError, ValueError, ET.ParseError) as err:
        sys.exit(f"Error: {err}")
    out = pathlib.Path(a.out)
    if (out / "channel.json").exists():
        sys.exit(f"Error: {out / 'channel.json'} already exists. Choose another folder.")
    (out / "thumbnails").mkdir(parents=True, exist_ok=True)
    missed = 0
    for v in data["videos"]:
        try:
            (out / "thumbnails" / f"{v['id']}.jpg").write_bytes(get(f"https://i.ytimg.com/vi/{v['id']}/mqdefault.jpg"))
            v["thumbnail"] = f"thumbnails/{v['id']}.jpg"
        except OSError:
            missed += 1
    (out / "channel.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), "utf-8")
    print(f"{data['channel']}: {len(data['videos'])} videos saved in {out}" + (f", {missed} thumbnails missing" if missed else ""))


if __name__ == "__main__":
    main()
