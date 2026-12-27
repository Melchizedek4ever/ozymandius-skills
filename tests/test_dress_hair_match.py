import itertools, json, pathlib, re, subprocess, sys, tempfile, unittest, xml.dom.minidom
S = pathlib.Path(__file__).parent.parent / "plugins/dress-hair-match/skills/dress-hair-match"
sys.path.insert(0, str(S / "scripts"))
import draw, match

STYLES, NECKS = match.DATA["styles"], match.DATA["necklines"]

class T(unittest.TestCase):
    def cli(self, *a): return subprocess.run([sys.executable, str(S / "scripts/match.py"), *a], capture_output=True, text=True)
    def base(self, *a): return self.cli("--neckline", "halter", "--length", "long", "--texture", "wavy", *a)

    def test_data_is_complete(self):
        self.assertEqual(len({s["id"] for s in STYLES}), len(STYLES))
        self.assertEqual(set(NECKS), set(draw.DRESS))
        for s in STYLES:
            self.assertTrue(set(s["lengths"]) <= set(match.LENGTHS) and set(s["textures"]) <= set(match.TEXTURES), s["id"])
            self.assertTrue(s["steps"] and s["ask"] and s["minutes"] > 0)
        for n in NECKS.values(): self.assertEqual(set(n["why"]), {"up", "half", "down", "side"})

    def test_every_hair_type_gets_ideas_it_can_do(self):
        by = {s["id"]: s for s in STYLES}
        for n, l, t in itertools.product(NECKS, match.LENGTHS, match.TEXTURES):
            if t == "braids-locs" and l in ("pixie", "chin"): continue
            looks = match.suggest(n, l, t)
            self.assertGreaterEqual(len(looks), 2, (n, l, t))
            for p in looks:
                self.assertIn(l, by[p["id"]]["lengths"]); self.assertIn(t, by[p["id"]]["textures"])
            self.assertEqual([p["score"] for p in looks], sorted((p["score"] for p in looks), reverse=True))

    def test_every_sketch_is_valid(self):
        for n in NECKS:
            for s in STYLES:
                for l, t in itertools.product(s["lengths"], s["textures"]):
                    xml.dom.minidom.parseString(draw.sketch(n, s["shape"], l, t, title="x"))

    def test_open_back_puts_hair_up_and_warns(self):
        self.assertEqual(match.suggest("strapless", "long", "straight", back_detail=True)[0]["kind"], "up")
        down = next(p for p in match.suggest("strapless", "long", "straight", back_detail=True, count=30) if p["kind"] == "down")
        self.assertTrue(any("back" in w for w in down["watch"]))

    def test_limits(self):
        self.assertTrue(all(p["minutes"] <= 10 for p in match.suggest("boat", "long", "coily", minutes=10)))
        self.assertTrue(all(p["kind"] != "up" and p["id"] != "side-braid" for p in match.suggest("boat", "long", "coily", avoid=["up", "side-braid"], count=30)))
        wave = lambda h: next(p["score"] for p in match.suggest("scoop", "long", "straight", humid=h, count=30) if p["id"] == "loose-waves")
        self.assertLess(wave(True), wave(False))

    def test_first_picks_vary(self):
        looks = match.suggest("off-shoulder", "shoulder", "curly", "formal")
        self.assertEqual(len({p["shape"] for p in looks}), 4)
        self.assertLessEqual(max(sum(q["kind"] == p["kind"] for q in looks) for p in looks), 2)

    def test_short_hair_reasons(self):
        for p in match.suggest("halter", "pixie", "coily", back_detail=True, earrings=True): self.assertNotIn("nape", " ".join(p["why"])); self.assertEqual(p["watch"], [w for w in p["watch"] if "occasions" in w])

    def test_nothing_fits(self):
        r = self.base("--minutes", "1"); self.assertEqual(r.returncode, 1); self.assertEqual(json.loads(r.stdout)["looks"], [])

    def test_files_and_escaping(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.base("--out", d + "/a.html", "--plan", d + "/p.json", "--title", "<script>x</script>")
            self.assertEqual(r.returncode, 0, r.stderr)
            page = pathlib.Path(d, "a.html").read_text()
            self.assertNotIn("<script", page); self.assertEqual(page.count("<svg"), 4)
            self.assertFalse(re.search(r'(?:src|href)=', page))
            self.assertEqual(len(json.loads(pathlib.Path(d, "p.json").read_text())["looks"]), 4)
            self.assertIn("already exists", self.base("--out", d + "/a.html").stderr)

    def test_bad_input(self):
        self.assertIn("colour like", self.base("--dress-color", "red;}").stderr)
        self.assertIn("unknown in --avoid", self.base("--avoid", "bunn").stderr)

if __name__ == "__main__": unittest.main()
