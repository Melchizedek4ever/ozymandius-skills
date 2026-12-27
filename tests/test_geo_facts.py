import contextlib, io, json, os, pathlib, re, sys, unittest, urllib.error
from unittest import mock
S = pathlib.Path(__file__).parent.parent / "plugins/geo-grounded-facts/skills/geo-grounded-facts"
sys.path.insert(0, str(S / "scripts"))
import geo, page
A, B, X, Y = "a" * 32, "b" * 32, "1" * 32, "2" * 32
st = lambda f, v, t="text", n=None: {"propertyName": f, "value": v, "valueType": t, "targetName": n}
hit = lambda i, name, space=A, types=(), views=0, count=5: {"id": i, "spaceId": space, "name": name, "typeNames": list(types), "spaceName": "S", "popularity": views, "statementCount": count}
def server(entries, batch=()):
    calls = []
    def ask(path, body=None):
        calls.append((path, body))
        if path == "/v1/entities/batch": return {"entities": list(batch)}
        got = entries[path.split("/")[-1]]
        if isinstance(got, Exception): raise got
        return {"name": "N", "statements": got}
    ask.calls = calls
    return ask

class T(unittest.TestCase):
    def test_near_matches_are_not_answers(self):
        r = geo.find("Akosombo Dam", ask=lambda p, b: {"results": [] if b["mode"] == "exact" else [hit(X, "Conemaugh Dam", types=["Dam"])]})
        self.assertEqual((r["entries_with_this_name"], r["results"][0]["same_name"]), (0, False)); self.assertIn("say Geo does not have it", r["note"])
        self.assertIn("nothing", geo.find("zz", ask=lambda p, b: {"results": []})["note"])

    def test_best_same_name_entry_comes_first(self):
        rows = [hit(X, "Anthropic", count=11), hit(Y, "anthropic", types=["Tweet"], count=99), hit(X, "ANTHROPIC", space=B, views=500, count=3)]
        r = geo.find("Anthropic", ask=lambda p, b: {"results": rows if b["mode"] == "exact" else [hit("3" * 32, "Anthropic PBC", views=9999), rows[0]]})
        self.assertEqual([x["read"] for x in r["results"]], [f"{B}/{X}", f"{A}/{X}", f"{A}/{Y}", f"{A}/{'3' * 32}"]); self.assertEqual(r["entries_with_this_name"], 3); self.assertTrue(r["results"][2]["records_what_someone_said"]); self.assertNotIn("views", r["results"][0])

    def test_claims_are_flagged_and_sources_followed(self):
        ask = server({X: [st("Types", "t", "reference", "Claim"), st("Is factual", False, "boolean"), st("Sources", Y, "reference", "A study"), st("Description", "It helps")], Y: [st("Web URL", "https://example.org/study")]})
        e = geo.entry(f"{A}/{X}", ask); f = " ".join(e["flags"])
        self.assertIn("what someone said", f); self.assertIn("Is factual", f); self.assertEqual(e["sources"], [{"title": "A study", "link": "https://example.org/study"}]); self.assertEqual(e["facts"], {"Description": ["It helps"]})

    def test_missing_sources_are_said(self):
        self.assertIn("No source is attached", geo.entry(f"{A}/{X}", server({X: [st("Height", 144, "integer")]}))["flags"][0])
        e = geo.entry(f"{A}/{X}", server({X: [st("Sources", Y, "reference", "Paper")], Y: geo.Problem("gone")})); self.assertEqual(e["sources"][0]["link"], None); self.assertIn("no link", e["flags"][0])
        many = {X: [st("Sources", f"{n:032x}", "reference", str(n)) for n in range(8)], **{f"{n:032x}": [st("URL", "https://a.example")] for n in range(8)}}
        self.assertEqual(geo.entry(f"{A}/{X}", server(many))["sources_not_opened"], 3)

    def test_names_from_the_shared_space(self):
        rows = [st("Country", Y, "reference"), st("Maker", "3" * 32, "reference"), st(None, "loose")]
        ask = server({X: rows}, [{"id": Y, "name": "United States"}]); e = geo.entry(f"{A}/{X}", ask)
        self.assertEqual(e["facts"], {"Country": ["United States"]}); self.assertEqual(e["could_not_be_named"], ["Maker", "(no field name): loose"]); self.assertEqual(ask.calls[1][1]["entityIds"], [Y, "3" * 32])

    def test_values(self):
        e = geo.entry(f"{A}/{X}", server({X: [st("Zero", 0, "integer"), st("Place", {"lat": 1, "lon": 2}, "point"), st("Vector", {"dims": 512}), st("Open", True, "boolean"), st("Tag", "a"), st("Tag", "a"), st("Tag", "b"), st("Updated At", "2026-12-04T17:23:23Z", "instant"), st("DOI", "10.1000/x1")]}))
        self.assertEqual(e["facts"], {"Zero": ["0"], "Place": ["1, 2"], "Open": ["yes"], "Tag": ["a", "b"]}); self.assertEqual((e["last_updated"], e["sources"][0]["link"]), ("2026-12-04", "https://doi.org/10.1000/x1"))
        with self.assertRaises(geo.Problem): geo.entry(f"{A}/{X}", server({X: []}))

    def test_disagreements(self):
        r = geo.read([f"{A}/{X}", f"{B}/{Y}"], server({X: [st("Description", "a"), st("Image", "https://i.example/1"), st("Height", "144"), st("River", "The Nile"), st("Only", "x")], Y: [st("Height", "150"), st("River", "the nile"), st("Description", "b"), st("Image", "https://i.example/2")]}))
        self.assertEqual(r["where_entries_differ"], [{"field": "Height", "values": {"entry 1": ["144"], "entry 2": ["150"]}}])

    def test_ids_and_links(self):
        self.assertEqual(geo.pair(f"https://www.geobrowser.io/spaces/{A}/entities/{X}"), [A, X]); self.assertEqual(geo.pair("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/" + X), [A, X])
        for bad in (X, "", "hello"):
            with self.assertRaises(geo.Problem): geo.pair(bad)
        with self.assertRaises(geo.Problem): geo.an_id("../../x")
        self.assertIsNone(geo.web("javascript:alert(1)"))

    def test_schema_and_query(self):
        ask = lambda p, b=None: {"types": [{"name": "Company", "entityCount": 3, "properties": [{"name": "Name", "valueType": "Text"}, {"name": A}]}, {"name": B}]}
        self.assertEqual(geo.schema(A, ask=ask)["types"], [{"name": "Company", "entries": 3}]); self.assertEqual(geo.schema(A, "company", ask)["fields"], [{"name": "Name", "holds": "Text"}])
        with self.assertRaises(geo.Problem): geo.schema(A, "Dog", ask)
        sent = {}
        def q(p, b): sent.update(b); return {"rows": [{"n": "x\x1b[31m", "c": 2}], "hasMore": True}
        r = geo.query(A, "Q", ["a=5", "b=1.5", "c=x=y", "d=2021-01"], ask=q); self.assertEqual(sent["params"], {"a": 5, "b": 1.5, "c": "x=y", "d": "2021-01"}); self.assertEqual((r["rows"], r["more_rows_exist"]), ([{"n": "x[31m", "c": 2}], True))
        with self.assertRaises(geo.Problem): geo.query(A, "Q", ["oops"], ask=q)

    def test_requests(self):
        seen = {}
        class Reply(io.BytesIO): headers = {"X-RateLimit-Remaining": "7"}
        class Opener:
            def open(self, req, timeout): seen.update(url=req.full_url, auth=req.get_header("Authorization")); return Reply(b"{}")
        with mock.patch.object(geo.urllib.request, "build_opener", return_value=Opener()):
            with mock.patch.dict(os.environ, {"GEO_API_KEY": " k1\n"}): geo.call("/v1/x"); self.assertEqual(seen, {"url": "https://relay.geobrowser.io/v1/x", "auth": "Bearer k1"})
            with mock.patch.dict(os.environ): os.environ.pop("GEO_API_KEY", None); geo.call("/v1/x"); self.assertIsNone(seen["auth"])
        self.assertEqual(geo.left["units"], 7); self.assertIsNone(geo.NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.example"))
        for code, words in ((402, "used up"), (404, "nothing at that ID"), (422, "Company"), (504, "answered 504")):
            err = urllib.error.HTTPError("u", code, "", {}, io.BytesIO(b'{"message":"No type","didYouMean":["Company"]}' if code == 422 else b"error code: 504"))
            with mock.patch.object(geo.urllib.request, "build_opener") as o:
                o.return_value.open.side_effect = err
                with self.assertRaisesRegex(geo.Problem, words): geo.call("/v1/x")

    def test_page_escapes(self):
        ask = server({X: [st("<b>k</b>", "<script>x</script>"), st("Web URL", "javascript:alert(1)"), st("Source", 'https://a.example/"onmouseover=1')], Y: [st("<b>k</b>", "<i>")]})
        h = page.page(geo.read([f"{A}/{X}", f"{A}/{Y}"], ask)); self.assertFalse(re.search(r'<script|<i>|<b>k|href="javascript|"onmouseover|src=', h)); self.assertIn("entries differ", h)

    def test_command_line(self):
        def go(*a):
            out = io.StringIO()
            with mock.patch.object(sys, "argv", ["geo.py", *a]), contextlib.redirect_stdout(out): geo.main()
            return json.loads(out.getvalue())
        with mock.patch.object(geo, "call", return_value={"spaces": [{"name": "Health", "id": A}]}): self.assertEqual(go("spaces", "sleep")["spaces"][0]["id"], A)
        with self.assertRaises(SystemExit) as c: go("read", "nope")
        self.assertIn("Error", str(c.exception))

    def test_instructions(self):
        t = (S / "SKILL.md").read_text("utf-8"); self.assertLess(len(re.search(r"description: (.*)", t)[1]), 1024); self.assertIn("Never fill a gap from memory", t)
        for f in re.findall(r"(?:references|scripts)/[\w./-]+\w", t): self.assertTrue((S / f).exists(), f)
        self.assertIn("GEO Browser, PB LLC", (S / "references/geo/LICENSE.txt").read_text("utf-8"))
        self.assertEqual((S / "README.md").read_text("utf-8").split("## Limits")[1].strip(), (S.parent.parent / "README.md").read_text("utf-8").split("## Limits")[1].split("## Install")[0].strip())

if __name__ == "__main__": unittest.main()
