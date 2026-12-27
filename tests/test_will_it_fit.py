import copy, json, pathlib, re, subprocess, sys, tempfile, unittest
S = pathlib.Path(__file__).parent.parent / "plugins/will-it-fit/skills/will-it-fit"
sys.path.insert(0, str(S / "scripts"))
import fit, page

BODY = [{"size": "S", "bust": [84, 88], "waist": [66, 70], "hip": [92, 96]}, {"size": "M", "bust": [89, 94], "waist": [71, 76], "hip": [97, 102]}, {"size": "L", "bust": [95, 100], "waist": [77, 82], "hip": [103, 108]}]
def ask(you=None, sizes=BODY, garment="dress", brand=None, **k):
    return fit.run({"garment": garment, "you": you or {}, "brands": [{"name": "X", "sizes": copy.deepcopy(sizes), **(brand or {})}], **k})["results"][0]

class T(unittest.TestCase):
    def test_every_size_is_picked_for_the_body_it_is_made_for(self):
        for row in BODY:
            r = ask({k: sum(row[k]) / 2 for k in ("bust", "waist", "hip")})
            self.assertEqual((r["size"], r["verdict"], r["confidence"]), (row["size"], "good match", "good"))

    def test_inches_and_cm_agree(self):
        inches = [{k: v if k == "size" else [x / 2.54 for x in v] for k, v in r.items()} for r in BODY]
        a, b = ask({"bust": 91, "waist": 74, "hip": 100}), ask({"bust": 91, "waist": 74, "hip": 100}, inches, brand={"unit": "in"})
        self.assertEqual((a["size"], a["verdict"]), (b["size"], b["verdict"]))
        self.assertEqual(fit._cm(10, "in", ""), 25.4)

    def test_mixed_measurements_fit_the_largest_part(self):
        r = ask({"bust": 97, "waist": 70, "hip": 105})
        self.assertEqual((r["size"], r["verdict"]), ("L", "compromise"))
        self.assertIn("loose at the waist by about 7 cm", r["why"].lower()); self.assertIn("tailor", r["tip"])

    def test_chart_that_does_not_reach(self):
        big, small = ask({"bust": 112, "waist": 95, "hip": 120}), ask({"bust": 74, "waist": 56, "hip": 80})
        self.assertEqual((big["verdict"], big["size"]), ("chart stops too small", None))
        self.assertEqual((small["verdict"], small["size"]), ("chart starts too big", None))

    def test_never_guesses_when_numbers_are_missing(self):
        self.assertEqual(ask({"sleeve": 60})["verdict"], "can't tell")
        r = ask({"bust": 91, "waist": 74, "hip": 100}, [{"size": "M", "length": 110}])
        self.assertEqual((r["verdict"], r["size"]), ("can't tell", None)); self.assertIn("no bust, waist or hip numbers", r["why"])
        # A garment you own cannot be compared with a chart of body sizes.
        self.assertEqual(ask(None, my_garment={"bust": 100, "waist": 82, "hip": 108})["verdict"], "can't tell")
        partial = ask({"bust": 91})
        self.assertEqual((partial["size"], partial["missing"], partial["confidence"]), ("M", ["waist", "hip"], "partial"))

    def test_stretch_allows_a_closer_size(self):
        you = {"bust": 97, "waist": 79, "hip": 105}
        self.assertEqual(ask(you, BODY[:2])["verdict"], "chart stops too small")
        self.assertEqual(ask(you, BODY[:2], stretch="high")["size"], "M")

    def test_garment_charts_leave_room(self):
        g = [{"size": s, "bust": b} for s, b in (("S", 92), ("M", 98), ("L", 104), ("XL", 110))]
        pick = lambda f, **k: ask({"bust": 91}, g, "top", {"chart": "garment"}, fit=f, **k)["size"]
        self.assertEqual((pick("close"), pick("regular"), pick("loose")), ("S", "M", "XL"))
        flat = [{"size": r["size"], "bust": r["bust"] / 2} for r in g]
        self.assertEqual(ask({"bust": 91}, flat, "top", {"chart": "garment", "flat": True})["size"], "M")
        mine = ask(None, g, "top", {"chart": "garment"}, my_garment={"bust": 52}, my_garment_flat=True)
        self.assertEqual((mine["size"], mine["parts"][0]["compared_with"]), ("L", "garment you own"))

    def test_chart_order_and_mistakes(self):
        you = {"bust": 97, "waist": 79, "hip": 105}
        self.assertEqual(ask(you, BODY[::-1])["size"], "L"); self.assertEqual(ask(you, BODY[::-1])["chart_notes"], [])
        bad = copy.deepcopy(BODY); bad[1]["bust"] = [109, 114]
        self.assertEqual(ask(you, bad)["confidence"], "low")
        self.assertTrue(any("inches" in n for n in ask(you, [{"size": "8", "bust": 35, "waist": 28, "hip": 38}])["chart_notes"]))

    def test_single_numbers_reach_halfway(self):
        s = [{"size": "8", "bust": 88}, {"size": "10", "bust": 92}, {"size": "12", "bust": 98}]
        self.assertEqual([ask({"bust": b}, s, "top")["size"] for b in (89.9, 90.5, 94.9, 95.5)], ["8", "10", "10", "12"])

    def test_skip_and_lengths(self):
        self.assertEqual(ask({"bust": 91, "waist": 74, "hip": 120}, skip=["hip"])["size"], "M")
        r = ask({"waist": 74, "hip": 100, "inseam": 76}, [{**BODY[1], "inseam": 81}], "trousers")
        self.assertEqual(r["lengths"], ["Inseam is about 5.0 cm longer than yours."])

    def test_bad_input_is_explained(self):
        for k in ({"garment": "hat"}, {"fit": "baggy"}, {"you": {"bust": -1}}, {"you": {"bust": True}}, {"you": {"chest": 90}}, {"you": {"bust": [1, 2]}}, {"brands": []}, {"brands": [{"sizes": []}]}, {"unit": "ft"}, {"skip": ["arm"]}, {"brands": [{"sizes": [{"size": "S", "bust": 80}] * 2}]}):
            with self.assertRaises(fit.Problem, msg=k): fit.run({"garment": "dress", "you": {"bust": 90}, "brands": [{"sizes": BODY}], **k})

    def test_command_and_page(self):
        with tempfile.TemporaryDirectory() as d:
            out = pathlib.Path(d) / "f.html"; run = lambda *a, **k: subprocess.run([sys.executable, str(S / "scripts/fit.py"), *a], capture_output=True, text=True, **k)
            r = run(str(S / "references/example.json"), "--out", str(out))
            self.assertEqual([x["size"] for x in json.loads(r.stdout)["results"]], ["L", "12", "40"], r.stderr)
            before = out.read_text(); self.assertEqual(run(str(S / "references/example.json"), "--out", str(out)).returncode, 2); self.assertEqual(out.read_text(), before)
            self.assertEqual(run("-", input="{oops").returncode, 2)
        evil = fit.run({"garment": "top", "you": {"bust": 91}, "brands": [{"name": "<script>x</script>", "item": "<img src=x>", "sizes": BODY}]})
        h = page.page(evil); self.assertNotIn("<script", h); self.assertNotIn("<img", h); self.assertIsNone(re.search(r"https?://", h))

    def test_scripts_use_no_network(self):
        for f in (S / "scripts").glob("*.py"): self.assertIsNone(re.search(r"\b(urllib|requests|socket|http\.client|subprocess|eval|exec)\b", f.read_text()), f)

if __name__ == "__main__": unittest.main()
