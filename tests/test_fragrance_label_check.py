import json, pathlib, re, subprocess, sys, tempfile, unittest
S = pathlib.Path(__file__).parent.parent / "plugins/fragrance-label-check/skills/fragrance-label-check"
sys.path.insert(0, str(S / "scripts"))
import check, report

LIST = check.LAW["allergens"]
def go(**k): return check.run({"type": "leave-on", "placed_on_market": "2027-01-15", **k})
def one(name, percent, **k): return go(ingredients=[{"name": name, "percent": percent}], **k)
def row(r, name): return next(x for x in r["rows"] if x["label_name"] == name)

class T(unittest.TestCase):
    def test_data(self):
        self.assertEqual(len(LIST), 81); self.assertEqual(len({e["ref"] for e in LIST}), 81); self.assertEqual(len({e["label"] for e in LIST}), 81)
        self.assertEqual(sum(not e["new"] for e in LIST), 24)  # the allergens already named before 2023
        for e in LIST + check.LAW["banned"]:
            self.assertTrue(e["cas"])
            for c in e["cas"]: self.assertEqual(sum(int(d) * i for i, d in enumerate(reversed(c.replace("-", "")[:-1]), 1)) % 10, int(c[-1]), c)

    def test_every_name_leads_to_its_own_entry(self):
        for e in LIST:
            for n in [e["label"], *e["names"], *e["aliases"]]: self.assertEqual((check.identify(n)[0] or {}).get("ref"), e["ref"], n)
        for b in check.LAW["banned"]:
            for n in [b["name"], *b["aliases"]]: self.assertIs(check.identify(n)[1], b)

    def test_limit_is_above_not_at(self):
        for kind, limit in (("leave-on", .001), ("rinse-off", .01)):
            got = [one("Linalool", p, type=kind)["rows"][0]["status"] for p in (limit * .5, limit, limit * 1.01)]
            self.assertEqual(got, ["not needed", "not needed", "must be listed"])
        r = go(fragrance_percent=.8, fragrance_allergens=[{"name": "Linalool", "percent_in_fragrance": .125}])
        self.assertEqual((r["rows"][0]["percent"], r["rows"][0]["status"], r["rows"][0]["close_to_limit"]), (.001, "not needed", True))

    def test_sources_and_groups_are_added_up(self):
        r = go(fragrance_percent=1, fragrance_allergens=[{"name": "Geranial", "percent_in_fragrance": .06}, {"name": "Neral", "percent_in_fragrance": .06}])
        self.assertEqual((r["add_to_label"], r["rows"][0]["percent"]), (["Citral"], .0012))
        r = go(fragrance_percent=1, fragrance_allergens=[{"name": "Limonene", "percent_in_fragrance": .06}], ingredients=[{"name": "d-Limonene", "percent": .0006}])
        self.assertEqual(r["add_to_label"], ["Limonene"])

    def test_oil_and_its_linalool_are_both_named(self):  # the example AGES gives
        r = go(ingredients=[{"name": "Lavandula Angustifolia Oil", "percent": 1.3, "contains": [{"name": "Linalool", "percent": 45}]}])
        self.assertEqual(r["add_to_label"], ["Lavandula Oil/Extract", "Linalool"]); self.assertAlmostEqual(row(r, "Linalool")["percent"], .585)
        self.assertFalse(any("breakdown" in w for w in r["warnings"]))
        self.assertTrue(any("breakdown" in w for w in one("Lavender Oil", 1)["warnings"]))

    def test_label_states(self):
        f = [{"name": n, "percent": .5} for n in ("Linalool", "Geranial", "Vanillin")]
        r = go(ingredients=f, label="INGREDIENTS: Aqua, 1,2-Hexanediol, Linalool*, Geranial.")
        self.assertEqual({x["label_name"]: x["status"] for x in r["rows"]}, {"Linalool": "listed", "Citral": "wrong name", "Vanillin": "missing"})
        self.assertEqual((r["add_to_label"], r["rename"], r["verdict"]), (["Vanillin"], [{"from": ["Geranial"], "to": "Citral"}], "label needs changes"))
        self.assertEqual(go(ingredients=f, label="Aqua, linalool, CITRAL, Vanillin")["verdict"], "no allergen changes found")
        self.assertEqual(one("Pelargonium Graveolens Oil", 1, label="Pelargonium Graveolens Leaf Oil")["rows"][0]["status"], "listed")
        self.assertEqual(one("Juniperus Virginiana Wood Oil", 1, label="Juniperus Virginiana Wood Oil")["rows"][0]["status"], "wrong name")
        self.assertTrue(any("Coumarin" in w for w in go(ingredients=f, label="Coumarin")["warnings"]))
        self.assertEqual(check.split_label("Aqua, 1,2-Hexanediol, Parfum (Fragrance, blend); Citral."), ["Aqua", "1,2-Hexanediol", "Parfum (Fragrance, blend)", "Citral"])

    def test_older_stock(self):
        old = one("Vanillin", 1, label="Aqua", placed_on_market="2026-07-31")
        self.assertEqual((old["verdict"], old["rows"][0]["older_stock"]), ("older stock: allowed for now", True)); self.assertIn("2028-07-31", old["older_stock_note"])
        self.assertEqual(one("Vanillin", 1, label="Aqua", placed_on_market="2026-08-01")["verdict"], "label needs changes")
        self.assertEqual(one("Linalool", 1, label="Aqua", placed_on_market="2026-07-31")["verdict"], "label needs changes")
        self.assertTrue(any("No market date" in w for w in one("Vanillin", 1, placed_on_market=None)["warnings"]))

    def test_banned(self):
        for k in ({"ingredients": [{"name": "Lilial", "percent": .0001}]}, {"ingredients": [{"name": "x", "cas": "31906-04-4", "percent": 0.1}]}, {"ingredients": [{"name": "Linalool", "percent": 1}], "label": "Linalool, Butylphenyl Methylpropional"}):
            r = go(**k); self.assertEqual((r["verdict"], len(r["banned"])), ("stop: banned ingredient", 1))

    def test_zero_lines_in_a_supplier_statement(self):
        r = go(fragrance_percent=1, fragrance_allergens=[{"name": "Lilial", "percent_in_fragrance": 0}, {"name": "Vanillin", "percent_in_fragrance": 0}, {"name": "Citral", "percent_in_fragrance": 1}])
        self.assertEqual((r["banned"], r["listed_at_zero"], [x["label_name"] for x in r["rows"]]), ([], 1, ["Citral"]))

    def test_maximum_limits(self):
        r = one("Citral", .2)
        self.assertEqual([c["max_percent"] for c in r["over_max_for"]], [.11, .032, .15, .063]); self.assertEqual(r["over_max_for"][0]["applies_from"], "2027-01-01")
        self.assertEqual([c["max_percent"] for c in one("Methyl Salicylate", .07, type="rinse-off")["over_max_for"]], [.05, .002, .06])
        self.assertEqual(one("Citral", .03)["over_max_for"], []); self.assertEqual(len(one("Isoeugenol", .021)["over_max_for"]), 1); self.assertEqual(one("Isoeugenol", .02)["over_max_for"], [])

    def test_names_and_cas_that_disagree(self):
        self.assertIn("name points to Linalool", check.identify("Linalool", "121-33-5")[2])
        self.assertIn("not a valid CAS", check.identify("Linalool", "78-70-7")[2])
        self.assertIn("shared by", check.identify("orange something", "72968-50-4")[2])
        self.assertEqual(go(ingredients=[{"name": "Mystery", "percent": 1}])["not_on_the_list"], ["Mystery"])

    def test_old_supplier_statement_and_parfum(self):
        f = dict(fragrance_percent=1, fragrance_allergens=[{"name": "Linalool", "percent_in_fragrance": 1}])
        self.assertTrue(any("2023/1545" in w for w in go(**f)["warnings"]))
        self.assertTrue(any("Parfum" in w for w in go(**f, label="Aqua, Fragrance, Linalool")["warnings"]))
        self.assertFalse(any("Parfum" in w for w in go(**f, label="Aqua, Parfum, Linalool")["warnings"]))

    def test_amounts(self):
        for v, want in ((.5, .5), ("0,5", .5), ("0.5 %", .5), ("<0.01", .01), ("0.1-0.5%", .5), ("0.1 to 0.5", .5)): self.assertEqual(check._number(v, ""), want)
        for v in ("trace", "50 ppm", -1, 101, None, True, "", float("nan")):
            with self.assertRaises(check.Problem, msg=v): check._number(v, "")

    def test_bad_input_is_explained(self):
        for k in ({"type": "cream"}, {}, {"label": "Aqua"}, {"fragrance_allergens": [{"name": "Linalool", "percent_in_fragrance": 1}]}, {"placed_on_market": "next May", "ingredients": [{"name": "Linalool", "percent": 1}]}):
            with self.assertRaises(check.Problem, msg=k): go(**k)

    def test_command_and_report(self):
        with tempfile.TemporaryDirectory() as d:
            out = pathlib.Path(d) / "r.html"; run = lambda *a, **k: subprocess.run([sys.executable, str(S / "scripts/check.py"), *a], capture_output=True, text=True, **k)
            r = run(str(S / "references/example.json"), "--out", str(out)); self.assertEqual(json.loads(r.stdout)["verdict"], "label needs changes", r.stderr); self.assertIn("Linalyl Acetate", out.read_text())
            before = out.read_text(); self.assertEqual(run(str(S / "references/example.json"), "--out", str(out)).returncode, 2); self.assertEqual(before, out.read_text())
            self.assertEqual(run("-", input="[]").returncode, 2); self.assertEqual(run("--find", "nothing").returncode, 1)
        h = report.report(go(product="<script>x</script>", ingredients=[{"name": "<img src=x>", "percent": 1}, {"name": "Linalool", "percent": 0}]))
        self.assertNotIn("<script", h); self.assertNotIn("<img", h); self.assertIsNone(re.search(r"https?://", h))

    def test_scripts_use_no_network(self):
        for f in (S / "scripts").glob("*.py"): self.assertIsNone(re.search(r"\b(urllib|requests|socket|http\.client|subprocess|eval|exec)\b", f.read_text()), f)

if __name__ == "__main__": unittest.main()
