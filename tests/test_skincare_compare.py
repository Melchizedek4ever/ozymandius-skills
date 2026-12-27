import json, pathlib, re, subprocess, sys, tempfile, unittest
S = pathlib.Path(__file__).parent.parent / "plugins/skincare-compare/skills/skincare-compare"
sys.path.insert(0, str(S / "scripts"))
import compare, page

def go(*lists, avoid=(), **k): return compare.run({"avoid": list(avoid), "products": [{"name": f"P{i}", "ingredients": x} for i, x in enumerate(lists)], **k})
def found(word, text):
    c = compare.avoid_check(word, compare.split_list(text)); return bool(c["yes"]), bool(c["maybe"])

class T(unittest.TestCase):
    def test_splits_real_lists(self):
        self.assertEqual(compare.split_list("Ingredients: Aqua, 1,2-Hexanediol, Butyrospermum Parkii (Shea) Butter, Parfum (Fragrance, blend), Acrylates/C10-30 Alkyl Acrylate Crosspolymer. +/- CI 77491, CI 77492"),
                         ["Aqua", "1,2-Hexanediol", "Butyrospermum Parkii (Shea) Butter", "Parfum (Fragrance, blend)", "Acrylates/C10-30 Alkyl Acrylate Crosspolymer"])
        self.assertEqual(compare.split_list("Water; Glycerin\nWater, Glycerol"), ["Water", "Glycerin"])

    def test_hidden_names(self):
        yes = {"fragrance": ["Linalool", "Parfum", "Lavandula Angustifolia (Lavender) Oil", "Citrus Limon Peel Oil", "CITRONELLOL"], "aloe": ["Aloe Barbadensis Leaf Juice"], "aloe vera": ["Aloe Barbadensis Leaf Juice"], "lavender": ["Lavandula Hybrida Oil"], "nuts": ["Prunus Amygdalus Dulcis (Sweet Almond) Oil"],
               "beeswax": ["Cera Alba"], "coconut": ["Cocos Nucifera Oil"], "silicone": ["Cyclopentasiloxane", "Dimethicone", "Phenyl Trimethicone"], "parabens": ["Methylparaben"], "alcohol": ["Alcohol Denat.", "SD Alcohol 40-B", "Alcohol"], "SLS": ["Sodium Lauryl Sulfate"], "pegs": ["PEG-100 Stearate"], "formaldehyde": ["DMDM Hydantoin"], "MI": ["Methylisothiazolinone"], "oat": ["Avena Sativa Kernel Flour"]}
        for word, names in yes.items():
            for n in names: self.assertTrue(found(word, f"Aqua, {n}, Glycerin")[0], (word, n))

    def test_no_false_alarms(self):
        for word, n in (("drying alcohol", "Cetearyl Alcohol, Cetyl Alcohol, Benzyl Alcohol, Stearyl Alcohol"), ("fragrance", "Aqua, Glycerin, Squalane, Helianthus Annuus Seed Oil, Tocopherol"), ("propylene glycol", "Butylene Glycol, Pentylene Glycol"), ("sulfates", "Magnesium Sulfate"), ("nuts", "Cocos Nucifera Oil, Myristica"), ("silicones", "Silica"), ("oat", "Coated Mica"), ("pegs", "Pegmatite"), ("bee products", "Beet Root Extract, Melatonin")):
            self.assertFalse(found(word, n)[0], (word, n))

    def test_maybe_is_kept_apart(self):
        self.assertEqual(found("coconut", "Aqua, Caprylic/Capric Triglyceride"), (False, True)); self.assertEqual(found("lavender", "Linalool"), (False, True))
        self.assertEqual(go("Aqua, Cocamidopropyl Betaine", avoid=["coconut"])["products"][0]["avoid_status"], "maybe")

    def test_unknown_item_is_matched_as_written_and_says_so(self):
        c = compare.avoid_check("bisabolol", ["Aqua", "Alpha-Bisabolol"]); self.assertTrue(c["yes"]); self.assertIn("another name", c["note"])

    def test_every_group_finds_its_own_names(self):
        for g, r in compare.DATA["avoid"].items():
            for n in r.get("names", []): self.assertTrue(found(g, n)[0], (g, n))
            for w in r.get("other_words", []): self.assertEqual(compare.find_rule(w)[0], g, w)

    def test_price_per_100(self):
        p = lambda **k: compare.run({"products": [{"name": "x", **k}]})["products"][0]["per_100"]
        self.assertEqual((p(price=10, size=50), p(price=10, size=1, unit="fl oz"), p(price=10, size=1, unit="oz"), p(price=10), p(price=5, size=.5, unit="l")), (20, 33.81, 35.27, None, 1))

    def test_likeness(self):
        a = "Aqua, Niacinamide, Glycerin, Panthenol, Xanthan Gum"
        r = go(a, "Water, Nicotinamide, Glycerol, Panthenol, Xanthan Gum", "Aqua, Dimethicone, Squalane")
        self.assertEqual([(p["score"], p["lists"]) for p in r["pairs"]], [(1.0, "very similar"), (0.0, "different"), (0.0, "different")])
        self.assertEqual(compare.likeness(["Aqua"], ["Water"]), 0)  # water alone is not a match

    def test_missing_list_is_not_a_pass(self):
        r = go("Aqua, Glycerin, Squalane, Urea", "", "Aqua, Parfum, Urea, Glycerin", avoid=["fragrance"])
        self.assertEqual([p["avoid_status"] for p in r["products"]], ["not listed", "can't tell", "contains"]); self.assertEqual(r["order"], ["P0", "P1", "P2"])
        h = page.page(go("", avoid=["fragrance"])); self.assertNotIn("None that we track", h); self.assertEqual(h.count("No ingredient list given."), 2)
        self.assertTrue(any("may contain" in n for n in go("Aqua, Talc, Mica, Silica [May contain: CI 77491]")["notes"]))
        self.assertTrue(any("full list" in n for n in go("Aqua, Parfum")["notes"]))

    def test_overlap_and_care_notes(self):
        r = compare.run({"products": [{"name": "New", "ingredients": "Aqua, Glycolic Acid, Phenoxyethanol, Niacinamide"}, {"name": "Mine", "owned": True, "ingredients": "Aqua, Retinol, Niacinamide, Glycerin"}]})
        self.assertEqual(([o["group"] for o in r["overlap"]], r["order"]), (["Niacinamide"], ["New"]))
        self.assertTrue(any("irritate" in n for n in r["notes"]) and any("pregnancy" in n and "Mine" in n for n in r["notes"]))
        self.assertEqual([k["after_one_percent_marker"] for k in r["products"][0]["key"]], [False, True])

    def test_bad_input_is_explained(self):
        ok = {"name": "x", "ingredients": "Aqua"}
        for d in ([], {}, {"products": [ok] * 2}, {"products": [{}]}, {"products": [{**ok, "price": "£5"}]}, {"products": [{**ok, "size": 0}]}, {"products": [{**ok, "size": 5, "unit": "cups"}]}, {"products": [ok], "avoid": "nuts"}, {"products": [ok], "avoid": [" "]}):
            with self.assertRaises(compare.Problem, msg=d): compare.run(d)

    def test_command_and_page(self):
        with tempfile.TemporaryDirectory() as d:
            out = pathlib.Path(d) / "s.html"; run = lambda *a, **k: subprocess.run([sys.executable, str(S / "scripts/compare.py"), *a], capture_output=True, text=True, **k)
            r = run(str(S / "references/example.json"), "--out", str(out)); self.assertEqual(json.loads(r.stdout)["order"], ["Serum B", "Serum C", "Serum A"], r.stderr)
            before = out.read_text(); self.assertEqual(run(str(S / "references/example.json"), "--out", str(out)).returncode, 2); self.assertEqual(before, out.read_text())
            self.assertEqual(run("-", input="{").returncode, 2); self.assertIn("aloe", run("--groups").stdout)
        h = page.page(compare.run({"currency": "<b>", "avoid": ["<img src=x>"], "products": [{"name": "<script>x</script>", "price": 1, "size": 1, "ingredients": "<i>Aqua</i>, <img src=x>"}]}))
        for bad in ("<script", "<img", "<i>"): self.assertNotIn(bad, h)
        self.assertIsNone(re.search(r"https?://", h)); self.assertNotIn("dupe", h.lower())

    def test_scripts_use_no_network(self):
        for f in (S / "scripts").glob("*.py"): self.assertIsNone(re.search(r"\b(urllib|requests|socket|http\.client|subprocess|eval|exec)\b", f.read_text()), f)

if __name__ == "__main__": unittest.main()
