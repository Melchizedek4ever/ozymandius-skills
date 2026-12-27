import json, pathlib, re, socket, subprocess, sys, tempfile, unittest
from unittest import mock
S = pathlib.Path(__file__).parent.parent / "plugins/geo-bounty-helper/skills/geo-bounty-helper"
sys.path.insert(0, str(S / "scripts"))
import bounties, check, page
NEED = json.loads((S / "references/example-bounty.json").read_text())
PAGE = check.norm("The Akosombo Dam, also called the Volta Dam, is a dam in Ghana. It opened in 1965, cost $1,234,500 and is 114.5 metres high. " + "filler text " * 30)
def one(props=None, need=None, name="Akosombo Dam", text=PAGE, problem="", **k):
    return check.run([{"name": name, "sources": ["https://a.example/1"], "properties": props or {}, **k}], need, reader=lambda u: (text, problem))["results"][0]
def req(name, kind): return {"requiredProperties": [{"name": name, "valueType": kind, "required": True}]}

class T(unittest.TestCase):
    def test_example_draft(self):
        items = check.load(S / "references/example-draft.json"); r = check.run(items, NEED, offline=True); f = {x["number"]: " ".join(x["fix"]) for x in r["results"]}
        self.assertEqual((f[1], f[2], f[4]), ("", "", "")); self.assertIn("photo", f[3]); self.assertIn("no commas or units", f[3]); self.assertIn("“Height” is missing", f[5]); self.assertIn("Same name as item 2", f[6]); self.assertIn("placeholder", f[6]); self.assertIn("at least 8", " ".join(r["notes"]))

    def test_mentions(self):
        m = lambda n, a=(): check.mention(n, a, PAGE)
        self.assertEqual(m("Akosombo Dam")[0], "named"); self.assertEqual(m("AKOSOMBO DAM (Ghana)")[0], "named"); self.assertEqual(m("Lake thing", ["Volta Dam"])[0], "named")
        self.assertEqual(m("Akosombo Dam, first review"), ("parts", ["first", "review"])); self.assertEqual(m("Hoover Bridge"), ("absent", ["hoover", "bridge"])); self.assertEqual(m("Ghan")[0], "absent")
        self.assertEqual(check.mention("Beyoncé", [], check.norm("songs by BEYONCE"))[0], "named"); self.assertEqual(check.mention("東京タワー", [], check.norm("これは東京タワーです"))[0], "named"); self.assertEqual(check.mention("ताजमहल", [], check.norm("यह ताजमहल है"))[0], "named")

    def test_name_not_on_page_is_a_prompt_not_an_error(self):
        r = one(name="Akosombo Dam, first review"); self.assertEqual((r["fix"], r["status"]), ([], "look")); self.assertIn("first, review", r["look"][0]); self.assertEqual(one()["status"], "ok")

    def test_unread_sources_are_never_counted_as_checked(self):
        r = one(text="", problem="the site answered 403"); self.assertEqual(r["status"], "look"); self.assertIn("Open this source yourself", r["look"][0])

    def test_values_are_looked_for(self):
        for v, k, ok in (("1965-02-01", "Date", 1), ("1970", "Date", 0), ("1234500", "Integer", 1), ("999", "Integer", 0), ("114.5", "Decimal", 1), ("114.50", "Decimal", 1), ("7", "Integer", 1)):
            self.assertEqual(one({"X": v}, req("X", k))["look"] == [], bool(ok), (v, k))

    def test_formats(self):
        b = check.bad_format
        for k, good, bad in (("date", ["1965", "2026-02", "2024-02-29"], ["1 May 2026", "2026-13", "2025-02-29", "65"]), ("integer", ["12", "-3", 5], ["1,200", "12 m", "1.5"]), ("decimal", ["1.5", 3], ["1,5", "3kg"]), ("url", ["https://a.b/c"], ["a.b"]), ("boolean", ["true", False], ["yes"]), ("point", ["5.6, -0.2", {"lat": 1, "lon": 2}], ["95,1", "x", {"lat": 1}])):
            for v in good: self.assertIsNone(b(k, v), (k, v))
            for v in bad: self.assertTrue(b(k, v), (k, v))

    def test_required_fields(self):
        n = req("Source page URL", "Text"); self.assertEqual(one(need=n)["fix"], []); n["requiredProperties"] += [{"name": "Name", "valueType": "Text"}, {"name": "Located in", "valueType": "Reference"}]
        self.assertEqual(one(need=n)["fix"], ["“Located in” is missing."]); self.assertEqual(one({"located  In": "Ghana"}, n)["fix"], []); self.assertEqual(one({"X": 0}, req("X", "Integer"))["fix"], [])
        self.assertIn("not matched", " ".join(check.run([{"name": "a", "sources": ["u"]}], {"requiredProperties": [{"name": "Z", "resolutionStatus": "unresolved"}]}, offline=True)["notes"]))

    def test_duplicates_and_shared_sources(self):
        r = check.run([{"name": n, "sources": ["https://a.example"]} for n in ("Museum of Modern Art", "Museum of Moderm Art", "MUSEUM of modern art!", "Item 2024 A", "Item 2025 A")], offline=True); x = r["results"]
        self.assertIn("Very close", x[1]["look"][0]); self.assertIn("Same name as item 1", x[2]["fix"][0]); self.assertEqual(x[4]["look"], []); self.assertEqual(r["shared_sources"][0]["items"], [1, 2, 3, 4, 5])

    def test_only_public_addresses_are_opened(self):
        for u in ("http://127.0.0.1/x", "http://localhost/", "http://169.254.169.254/latest", "http://10.0.0.5", "http://[::1]/", "file:///etc/passwd", "ftp://a.b/c"):
            self.assertEqual(check.read_page(u)[0], "", u); self.assertIn("web address", check.read_page(u)[1], u)
        with mock.patch.object(socket, "getaddrinfo", return_value=[(2, 1, 6, "", ("192.168.1.1", 80))]):
            with self.assertRaises(ValueError): check.Redirects().redirect_request(None, None, 302, "", {}, "http://looks-fine.example/")

    def test_page_text(self):
        self.assertEqual(check.norm(check.page_text(b"<style>a</style><p>Caf&eacute; <b>one</b></p><script>two</script><!-- three -->", "text/html")), "cafe one")
        self.assertIn("Red", check.page_text("Ré Red".encode("latin-1"), "text/html; charset=iso-8859-1"))
        with self.assertRaises(ValueError): check.page_text(b"%PDF-1.4 broken", "application/pdf")

    def test_csv(self):
        with tempfile.TemporaryDirectory() as d:
            f = pathlib.Path(d, "a.csv"); f.write_text("Name,Sources,Aliases,Year,Photo\nDam,https://a https://b,Volta|Big,1965,x.jpg\n", "utf-8-sig")
            self.assertEqual(check.load(f), [{"name": "Dam", "sources": ["https://a", "https://b"], "aliases": ["Volta", "Big"], "photo": "x.jpg", "properties": {"Year": "1965"}}])

    def test_finding_bounties(self):
        b = lambda i, **k: {"id": str(i), "text": f"Music {i}", "bountyStatus": "available", "difficulty": "Easy", "targetEntityCount": 5, "points": 10, "maxSubmissions": 1, **k}
        got = bounties.pick([b(1, difficulty="Hard", points=99), b(2, targetEntityCount=9), b(3), b(4, submissionCount=1), b(5, pendingReviewCount=1), b(6, bountyStatus="completed"), b(7, text="Art\u202e\x1b[31m", targetEntityCount=0, maxSubmissions=0)])
        self.assertEqual([x["link"][-1] for x in got], ["3", "2", "7", "1"]); self.assertEqual(got[2]["title"], "Art[31m"); self.assertEqual(len(bounties.pick([b(1), b(2, difficulty="Hard"), b(3, targetEntityCount=50)], ["MUSIC"], True, 10)), 1)
        self.assertEqual(bounties.bounty_id("https://www.geobrowser.io/bounties/e24b4cbbc5194cc89ddc1882f3341391?x=1"), "e24b4cbbc5194cc89ddc1882f3341391")
        with self.assertRaises(ValueError): bounties.bounty_id("https://geobrowser.io/bounties")

    def test_page_escapes(self):
        h = page.page(check.run([{"name": "<script>x</script>", "sources": ["https://a/<img src=x>"] , "properties": {"<b>": "tbd"}}] * 3, offline=True), "<i>t"); self.assertFalse(re.search(r"<script|<img|<b>|<i>", h)); self.assertFalse(re.search(r'<[^>]+(src|href)=', h))

    def test_command_line(self):
        c = lambda *a: subprocess.run([sys.executable, str(S / "scripts/check.py"), *a], capture_output=True, text=True); ex = str(S / "references/example-draft.json")
        with tempfile.TemporaryDirectory() as d:
            r = c(ex, "--bounty", str(S / "references/example-bounty.json"), "--offline", "--out", d + "/r.html"); self.assertEqual(json.loads(r.stdout)["to_fix"], 3, r.stderr); self.assertIn("ready to submit", pathlib.Path(d, "r.html").read_text("utf-8"))
            pathlib.Path(d, "b.json").write_text('{"items": 5}'); r = c(d + "/b.json"); self.assertNotEqual(r.returncode, 0); self.assertNotIn("Traceback", r.stderr)

    def test_instructions(self):
        t = (S / "SKILL.md").read_text("utf-8"); self.assertLess(len(re.search(r"description: (.*)", t)[1]), 1024); self.assertIn("wait for their approval", t)
        for f in re.findall(r"`(references/[\w./-]+|scripts/[\w./-]+)`", t): self.assertTrue((S / f).exists(), f)
        g = S / "references/geo"; self.assertIn("GEO Browser, PB LLC", (g / "LICENSE.txt").read_text("utf-8")); self.assertNotIn("Bearer $(cat", "".join(p.read_text("utf-8") for p in g.glob("*.md")))
        self.assertEqual((S / "README.md").read_text("utf-8").split("## Limits")[1].strip(), (S.parent.parent / "README.md").read_text("utf-8").split("## Limits")[1].split("## Install")[0].strip())

if __name__ == "__main__": unittest.main()
