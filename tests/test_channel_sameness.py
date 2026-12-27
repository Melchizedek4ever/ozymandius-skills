import json, pathlib, re, subprocess, sys, tempfile, unittest
S = pathlib.Path(__file__).parent.parent / "plugins/channel-sameness-check/skills/channel-sameness-check"
sys.path.insert(0, str(S / "scripts"))
import check, feed, page
EX = json.loads((S / "references/example.json").read_text("utf-8"))
TPL = "Did you know that {0} can live for {1} years? Scientists were stunned when they found {0} hiding in {2}. What happened next will change how you see the world. Nobody could explain why {0} came back every single night. Some people say it was hungry and others say it was lost. Either way {0} is one of the strangest things ever recorded on camera."
FILL = [("the octopus", "ten", "a jar"), ("this cactus", "fifty", "an old cave"), ("one spider", "three", "my kitchen")]
def vids(*texts, **k): return {"videos": [{"title": f"Video about {'abcdefgh'[i]}{i}", "script_text": t, **k} for i, t in enumerate(texts)]}
def words(n, tag): return " ".join(f"{tag}{i}" for i in range(n))

class T(unittest.TestCase):
    def test_example(self):
        r = check.run(json.loads(json.dumps(EX)))
        self.assertEqual((r["scripts"]["level"], r["scripts"]["alike"]), ("high", [0, 1, 2, 3, 4])); self.assertEqual(r["titles"]["alike"], [0, 1, 2, 3, 4])
        self.assertTrue(set(r["look_at_first"]) <= {1, 2, 3, 4, 5}); self.assertEqual(r["thumbnails"]["level"], "not checked")
        used = [i for x in r["scripts"]["examples"] for i in (x["a"], x["b"])]; self.assertEqual((len(used), len(set(used))), (4, 4))
        self.assertEqual(r["titles"]["groups"][0]["pattern"], "the … nature's strangest …")

    def test_fill_in_the_blank_is_high_and_shown(self):
        r = check.run(vids(*[TPL.format(*f) for f in FILL])); self.assertEqual(r["scripts"]["level"], "high")
        p = r["scripts"]["examples"][0]["passages"][0]; self.assertTrue(any(same for _, same in p["a"]) and any(not same for _, same in p["a"]))

    def test_same_intro_and_outro_are_not_counted(self):
        i, o = "Hello and welcome back to the show everyone it is great to see you. ", " Thank you for watching and please subscribe for more videos like this one."
        r = check.run(vids(*[i + words(200, t) + o for t in "xyz"])); self.assertEqual((r["scripts"]["level"], r["scripts"]["pairs"]), ("low", [])); self.assertGreaterEqual(r["scripts"]["same_intro_words"], 13)

    def test_long_shared_block_is_not_excused_as_an_intro(self):
        self.assertEqual(check.run(vids(*[words(100, "s") + " " + words(100, t) for t in "xyz"]))["scripts"]["level"], "high")

    def test_everyday_phrases_do_not_flag(self):
        self.assertEqual(check.run(vids(*[words(25, t) + " at the end of the day " + words(20, t + "q") for t in "xyz"]))["scripts"]["level"], "low")

    def test_other_languages(self):
        hi = "नमस्ते दोस्तों आज हम {0} के बारे में बात करेंगे जो बहुत ही अजीब है और किसी को नहीं पता कि यह {1} में कैसे रहता है लेकिन वैज्ञानिकों ने एक नई खोज की है जिसने सब कुछ बदल दिया और अब पूरी दुनिया {0} को अलग नज़र से देखती है क्योंकि यह सच में सबसे अनोखा जीव है"
        ja = "皆さんこんにちは今日は{0}について話します科学者たちは{1}でとても不思議な発見をしましたその理由は誰にも説明できませんでしたしかし最近になって新しい事実が分かりました"
        for t in (hi, ja): self.assertEqual(check.run(vids(*[t.format(a, b) for a, b in (("कछुआ", "नदी"), ("साँप", "जंगल"), ("मोर", "गाँव"))]))["scripts"]["level"], "high")
        self.assertEqual([t[0] for t in check.tokens("नमस्ते दोस्तों, don’t")], ["नमस्ते", "दोस्तों", "don't"])

    def test_titles(self):
        g = lambda *t: [(x["pattern"], x["videos"]) for x in check.title_groups(list(t))]
        self.assertEqual(g("Top 10 Best Dogs", "Top 25 Cats Ever", "Why Fish Sleep", "Top 5 Odd Birds"), [("top [number] …", [0, 1, 3])])
        self.assertEqual(g("Why Rust Won | TED", "How Bees Dance At Night | TED", "My Worst Day Ever | TED"), []); self.assertEqual(g("Why cats purr", "How bees dance", "What dogs dream"), [])
        self.assertEqual(g("Top 10 Dogs", "Top 5 Cats"), [])

    def test_captions(self):
        srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\n<i>Hello there</i>\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\nIn 1978 &amp; later\r\n"
        self.assertEqual(check.clean_script(srt, ".srt"), "Hello there\nIn 1978 & later")
        vtt = "WEBVTT\nKind: captions\n\nNOTE x\ny\n\n00:01.000 --> 00:02.000 align:start\nso<00:01.500><c> today</c>\n\n00:02.000 --> 00:03.000\nso today\nwe go"
        self.assertEqual(check.clean_script(vtt, ".vtt"), "so today\nwe go")

    def test_script_files_are_matched(self):
        with tempfile.TemporaryDirectory() as d:
            for n in ("abcdefghijk.txt", "Why_Bees_Dance.srt", "random notes.md", "photo.png"): pathlib.Path(d, n).write_text("x")
            v = [{"title": "One", "id": "abcdefghijk"}, {"title": "Why Bees Dance"}, {"title": "Three"}]
            self.assertEqual(check.match_scripts(v, d), ["random notes.md"]); self.assertTrue(v[0]["script"].endswith("k.txt") and v[1]["script"].endswith("Dance.srt") and "script" not in v[2])

    def test_problems_are_reported(self):
        with self.assertRaises(ValueError): check.run(vids("a", "b"))
        d = vids("short", TPL, TPL); d["videos"].append({"title": "Gone", "script": "missing.txt"}); n = " ".join(check.run(d)["notes"]); self.assertIn("too short", n); self.assertIn("Gone", n)
        self.assertEqual(check.run(vids("", "", ""))["scripts"]["level"], "not checked")

    def test_thumbnails(self):
        from PIL import Image, ImageDraw
        with tempfile.TemporaryDirectory() as d:
            def make(n, bg, box, fg):
                im = Image.new("RGB", (320, 180), bg); ImageDraw.Draw(im).rectangle(box, fill=fg); im.save(f"{d}/{n}.jpg")
            make(0, "#102040", (20, 20, 150, 160), "#ffcc00"); make(1, "#142444", (20, 24, 146, 160), "#f8c400"); make(2, "#e8f4e0", (190, 60, 310, 175), "#902020"); make(3, "#903090", (0, 0, 320, 60), "#ffffff")
            r = check.run({"videos": [{"title": f"Clip {c}", "thumbnail": f"{i}.jpg"} for i, c in enumerate("abcd")]}, d); self.assertEqual(r["thumbnails"]["groups"], [[0, 1]])
            pathlib.Path(d, "2.jpg").write_text("no"); self.assertIn("could not be read", " ".join(check.run({"videos": [{"title": f"Clip {c}", "thumbnail": f"{i}.jpg"} for i, c in enumerate("abcd")]}, d)["notes"]))

    def test_feed(self):
        self.assertEqual(feed.channel_id("https://www.youtube.com/channel/UCsXVk37bltHxD1rDPwtNM8Q/videos"), "UCsXVk37bltHxD1rDPwtNM8Q")
        for bad in ("@name", "UCshort", "https://youtube.com/@x"):
            with self.assertRaises(ValueError): feed.channel_id(bad)
        e = lambda i, k: f'<entry><yt:videoId>{i}</yt:videoId><title>A &amp; B</title><link rel="alternate" href="https://www.youtube.com/{k}"/><published>2026-12-15T15:00:07+00:00</published><media:group><media:community><media:statistics views="42"/></media:community></media:group></entry>'
        x = f'<feed xmlns:yt="{feed.NS["yt"]}" xmlns:media="{feed.NS["m"]}" xmlns="{feed.NS["a"]}"><title>Chan</title>{e("h_eoe--f5Jk", "shorts/h_eoe--f5Jk")}{e("../../evil", "watch")}</feed>'
        self.assertEqual(feed.parse(x), {"channel": "Chan", "videos": [{"id": "h_eoe--f5Jk", "title": "A & B", "published": "2026-12-15", "views": 42, "short": True}]})

    def test_page_escapes_and_stays_offline(self):
        d = json.loads(json.dumps(EX)); d["videos"][0]["title"] = "<script>alert(1)</script>"; d["videos"][0]["script_text"] = d["videos"][0]["script_text"].replace("scientists", "<img src=x>"); d["reading"] = ["<b>hi</b>"]
        h = page.page(check.run(d), d["videos"], "."); self.assertNotIn("<script", h); self.assertNotIn("<img src=x", h); self.assertNotIn("<b>hi", h); self.assertFalse(re.search(r'(src|href)="?(https?:)?//', h))

    def test_command_line(self):
        with tempfile.TemporaryDirectory() as d:
            for i, f in enumerate(FILL): pathlib.Path(d, f"s{i} talk.txt").write_text(TPL.format(*f))
            c = lambda *a: subprocess.run([sys.executable, str(S / "scripts/check.py"), *a], capture_output=True, text=True)
            r = c("--scripts", d, "--out", d + "/r.html"); self.assertEqual(json.loads(r.stdout)["scripts"]["level"], "high", r.stderr); self.assertIn("A lot alike", pathlib.Path(d, "r.html").read_text("utf-8"))
            r = c(d + "/none.json"); self.assertNotEqual(r.returncode, 0); self.assertNotIn("Traceback", r.stderr)

    def test_no_promises_and_only_feed_goes_online(self):
        for f in ("check.py", "page.py"): self.assertNotRegex((S / "scripts" / f).read_text("utf-8"), r"import (urllib|socket|http|requests)|https?://")
        text = (S / "SKILL.md").read_text("utf-8"); self.assertLess(len(re.search(r"description: (.*)", text)[1]), 1024)
        self.assertEqual((S / "README.md").read_text("utf-8").split("## Limits")[1].strip(), (S.parent.parent / "README.md").read_text("utf-8").split("## Limits")[1].split("## Install")[0].strip())

if __name__ == "__main__": unittest.main()
