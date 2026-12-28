import copy, datetime, itertools, json, pathlib, random, re, subprocess, sys, tempfile, unittest
P = pathlib.Path(__file__).parent.parent / "plugins/credit-card-rewards-advisor"
S = P / "skills/credit-card-rewards-advisor"
sys.path.insert(0, str(S / "scripts"))
import page, rewards_math as rm
DAY = datetime.date(2026, 12, 28)
load = lambda n: json.loads((S / f"references/example-{n}.json").read_text("utf-8"))
WHO = {"residence": "US", "card_countries": ["US"], "home_currency": "USD", "pays_in_full": True, "goal": "cash", "existing_cards": []}

def case(cards, spend=(("all", 10000),), **more):
    who = {**WHO, "spend": [{"bucket": b, "annual": a} for b, a in spend], **more.pop("profile", {})}
    return {"profile": who, "cards": cards, **more}

def card(name="A", pct=2, fee=0, status="candidate", **more):
    return {"name": name, "status": status, "kind": "cash", "annual_fee": fee, "base": {"units": pct, "per": 100}, **more}

def tier(cap, worth): return {"cap": cap, "worth": {i: (g, 0.0) for i, g in worth.items()}}
def one(r, name): return next(c for c in r["cards"] if c["card"] == name)


class Intake(unittest.TestCase):
    def test_routes(self):
        for home, cards, cur, want in [("US", ["US"], "USD", "us"), ("PR", ["US"], "USD", "us"), ("GB", ["GB"], "GBP", "global"), ("EC", ["EC"], "USD", "global"),
                                       ("GH", ["GH", "US"], "GHS", "hybrid"), ("US", ["US"], "EUR", "hybrid"), ("US", ["IN", "US"], "USD", "hybrid"), ("CA", ["US"], "USD", "hybrid")]:
            r = rm.intake({"residence": home, "card_countries": cards, "home_currency": cur})
            self.assertEqual(r["track"], want, (home, cards, cur)); self.assertEqual(len(r["read"]), 2 if want == "hybrid" else 1)
            self.assertTrue(all((S / f).exists() for f in r["read"]))

    def test_asks_three_at_most_and_nothing_already_answered(self):
        r = rm.intake({}); self.assertEqual((r["track"], r["ready"], len(r["ask_now"])), (None, False, 3)); self.assertIn("country", r["ask_now"][0])
        r = rm.intake({k: WHO[k] for k in ("residence", "card_countries", "home_currency", "goal")})
        self.assertEqual(r["still_missing"], ["pays_in_full", "spend", "existing_cards", "risk"]); self.assertFalse(any("country do you live" in q or "want most" in q for q in r["ask_now"]))

    def test_trip_is_asked_only_for_travel_and_risk_never_blocks(self):
        p = case([])["profile"]; self.assertTrue(rm.intake(p)["ready"]); self.assertEqual(len(rm.intake(p)["ask_if_useful"]), 1)
        r = rm.intake({**p, "goal": "travel"}); self.assertFalse(r["ready"]); self.assertIn("trip", r["ask_now"][0])
        self.assertTrue(rm.intake({**p, "goal": "travel", "timeline": "2027-05"})["ready"])

    def test_declined_is_not_asked_again(self):
        r = rm.intake({**case([])["profile"], "goal": "declined", "pays_in_full": "declined"}); self.assertTrue(r["ready"]); self.assertEqual(r["treat_as_assumption"], ["pays_in_full", "goal"])

    def test_debt_first(self):
        self.assertIn("debt_first", rm.intake({"pays_in_full": False})); self.assertNotIn("debt_first", rm.intake({"pays_in_full": True}))
        r = rm.plan(case([card()], profile={"pays_in_full": False, "carried_debt": {"amount": 5000, "interest_pct": 20}}), DAY); self.assertEqual(r["debt_first"]["interest_a_year"], 1000)

    def test_bad_profiles_are_refused(self):
        for bad in ({"residence": "usa"}, {"surprise": 1}, {"spend": []}, {"spend": [{"bucket": "x", "annual": -1}]}, {"spend": [{"bucket": "x", "annual": True}]}, {"pays_in_full": 1},
                    {"goal": "yacht"}, {"trip": "4111 1111 1111 1111"}, {"existing_cards": [{"name": "Visa 4111-1111-1111-1111"}]}, []):
            with self.assertRaises(rm.Problem, msg=bad): rm.intake(bad)

    def test_no_plan_without_route_or_spending(self):
        for p in ({}, {k: v for k, v in WHO.items()}):
            with self.assertRaisesRegex(rm.Problem, "Ask first"): rm.plan({"profile": p, "cards": [card()]}, DAY)


class Sums(unittest.TestCase):
    def test_us_example_by_hand(self):
        r = rm.plan(load("us"), DAY); c = one(r, "Example Premium Card")
        # 9000 x 3 x 1.4c + 23000 x 1 x 1.4c = 700; credits 200 + 45; lounge 50; fee 550
        self.assertEqual((c["rewards_if_only_card"], c["credits_advertised"], c["credits_counted"], c["perks_counted"], c["net_if_only_card"]), (700, 480, 245, 50, 445))
        # everyday card: 6000 x 4 x 1.4c + 5000 x 3 x 1.4c = 546; flat card 21000 x 2% = 420; fee 95
        self.assertEqual((r["track"], r["best_set"]["cards"], r["best_set"]["net_each_year"]), ("us", ["Example Flat Card", "Example Everyday Card"], 871))
        self.assertEqual((r["best_set"]["first_year_net"], r["gain_over_now"]), (1571, 288))
        self.assertEqual([x["cents_per_unit"] for x in r["redemptions"]], [1.8, 1.25]); self.assertEqual([x["what"] for x in r["to_verify"]], ["Example Everyday Card: bonus units"])

    def test_cross_border_example_by_hand(self):
        r = rm.plan(load("cross-border"), DAY); b = r["best_set"]
        # local card 60000 / 10 x 0.1 = 600 less 200 fee; dollar card (28800 + 19500) x (1.5% - 1.2%) = 144.90
        self.assertEqual((r["track"], b["net_each_year"], r["gain_over_now"]), ("hybrid", 544.9, 0)); self.assertEqual(b["cards"], ["Example Local Card", "Example Dollar Card"])
        self.assertEqual({u["bucket"]: u["card"] for u in b["use"]}, {"groceries and fuel": "Example Local Card", "online tools": "Example Dollar Card", "travel abroad": "Example Dollar Card"})

    def test_split_matches_trying_every_split(self):
        rnd = random.Random(7)
        for _ in range(60):
            nb, nt = rnd.randint(1, 3), rnd.randint(1, 3)
            spend = [rnd.randint(0, 4) for _ in range(nb)]
            tiers = [tier(rnd.randint(1, 5), {i: rnd.randint(1, 9) / 100 for i in range(nb) if rnd.random() < 0.8}) for _ in range(nt)]
            got = sum(v[1] for v in rm.allocate([{"tiers": tiers, "kind": "cash"}], spend).values())
            ways = [[w for w in itertools.product(range(s + 1), repeat=nt) if sum(w) <= s] for s in spend]
            best = 0
            for pick in itertools.product(*ways):
                if all(sum(p[t] for p in pick) <= tiers[t]["cap"] for t in range(nt)) and all(not p[t] or i in tiers[t]["worth"] for i, p in enumerate(pick) for t in range(nt)):
                    best = max(best, sum(p[t] * tiers[t]["worth"][i][0] for i, p in enumerate(pick) for t in range(nt) if p[t]))
            self.assertAlmostEqual(got, best, 6)

    def test_shared_quarterly_cap(self):
        c = card(pct=1, earn=[{"buckets": ["a", "b"], "units": 5, "per": 100, "cap": 1500, "cap_period": "quarter"}])
        self.assertEqual(one(rm.plan(case([c], (("a", 5000), ("b", 5000))), DAY), "A")["rewards_if_only_card"], 6000 * .05 + 4000 * .01)

    def test_breakeven(self):
        r = lambda c, **k: one(rm.plan(case([c], **k), DAY), "A")["breakeven_yearly_spend"]
        self.assertAlmostEqual(r(card(pct=3, fee=95), baseline_pct=2), 9500, 0); self.assertEqual(r(card()), 0); self.assertIsNone(r(card(pct=2, fee=95), baseline_pct=2))
        capped = card(pct=1, fee=95, earn=[{"buckets": ["all"], "units": 5, "per": 100, "cap": 3000}])
        self.assertIsNone(r(capped, baseline_pct=2)); capped["earn"][0]["cap"] = 6000; self.assertAlmostEqual(r(capped, baseline_pct=2), 95 / .03, 0)
        self.assertEqual(r(card(pct=1, fee=95, credits=[{"name": "x", "face": 300, "would_pay": 95}])), 0)

    def test_credits_count_only_what_they_would_pay(self):
        r = rm.plan(case([card(fee=100, credits=[{"name": "a", "face": 50, "would_pay": 80}, {"name": "b", "face": 300}])]), DAY)
        self.assertEqual((one(r, "A")["credits_counted"], r["credits_counted_as_zero_until_asked"]), (50, ["A: b"]))

    def test_same_perk_counts_once(self):
        two = [card(n, 1, 50, "held", keep=True, perks=[{"name": w, "times": 4, "saves_each": 35}]) for n, w in (("A", "Free bag"), ("B", "free bag "))]
        r = rm.plan(case(two), DAY); self.assertEqual((r["best_set"]["perks_counted"], one(r, "B")["lost_if_dropped"]), (140, -50))

    def test_bonus_needs_normal_spending(self):
        c = lambda spend: card(bonus={"units": 500, "spend": spend, "months": 3}); b = lambda s: rm.plan(case([c(s)]), DAY)["best_set"]
        self.assertEqual((b(2500)["first_year_net"], b(2501)["first_year_net"], b(2501)["welcome_offers"][0]["counted"]), (700, 200, False))

    def test_limits_on_cards_and_fees(self):
        cards = [card("A", 3, 50), card("B", 4, 90), card("Held", 1, 0, "held")]
        pick = lambda **risk: rm.plan(case(copy.deepcopy(cards), profile={"risk": risk}), DAY)["best_set"]["cards"]
        self.assertEqual((pick(max_new_cards=1), pick(max_new_cards=0), pick(max_total_fees=60)), (["B"], ["Held"], ["A"]))

    def test_foreign_costs_and_spending_left_off(self):
        abroad = {"profile": {"spend": [{"bucket": "trip", "annual": 1000, "currency": "EUR"}]}, "fx": {"EUR": 1.1}}
        b = rm.plan(case([card(pct=1, fx_fee_pct=3, status="held")], **abroad), DAY)["best_set"]; self.assertEqual((b["use"], b["net_each_year"]), ([], 0))
        r = rm.plan(case([card(pct=1, fx_fee_pct=3, status="held", keep=True)], **abroad), DAY); self.assertEqual(r["best_set"]["keep_off_these_cards"], [{"bucket": "trip", "spend": 1100}]); self.assertIn("Better paid another way", page.page(r))
        with self.assertRaisesRegex(rm.Problem, "fx_fee_pct is missing"): rm.plan(case([card()], **abroad), DAY)
        with self.assertRaisesRegex(rm.Problem, "funding_pct is missing"): rm.plan(case([card(currency="EUR", fx_fee_pct=0)], fx={"EUR": 1.1}), DAY)
        with self.assertRaisesRegex(rm.Problem, "fx EUR"): rm.plan(case([card(currency="EUR")]), DAY)

    def test_currency_does_not_change_the_answer(self):
        a = rm.plan(case([card(pct=2, fee=100, credits=[{"name": "c", "face": 40, "would_pay": 40}])]), DAY)
        b = rm.plan(case([card(pct=2, fee=50, currency="XXX", fx_fee_pct=0, funding_pct=0, credits=[{"name": "c", "face": 20, "would_pay": 20}])], fx={"XXX": 2}), DAY)
        self.assertEqual(a["best_set"]["net_each_year"], b["best_set"]["net_each_year"])

    def test_minimum_spend(self):
        r = rm.plan(case([card(pct=5, status="held", keep=True, min_monthly_spend=1000)]), DAY); self.assertEqual((r["best_set"]["net_each_year"], r["below_minimum_spend"]), (0, ["A"]))

    def test_redemptions(self):
        go = lambda **k: rm.plan(case([], redemptions=[{"name": "R", "cash_price": 500, "units": 25000, "cash_out_value": 0.01, **k}]), DAY)["redemptions"][0]
        self.assertEqual((go()["cents_per_unit"], go()["better"]), (2, "redeem")); self.assertEqual(go(would_pay=200)["better"], "cash out"); self.assertEqual(go(fees=600)["better"], "pay cash")
        self.assertEqual(go(units=25100, transfer_step=1000, transfer_bonus_pct=25)["units_needed"], 21000); self.assertEqual(go(transfer_ratio=.5)["units_needed"], 50000)
        self.assertEqual(go(units_missed=25000)["better"], "about the same"); self.assertIn("unknown", go(cash_out_value=None)["better"])

    def test_big_case_is_quick(self):
        cards = [card(f"C{n}", 1 + n / 10, n * 10, "held", earn=[{"buckets": [f"b{n}", f"b{(n + 1) % 8}"], "units": 4, "per": 100, "cap": 2000}]) for n in range(8)]
        t = datetime.datetime.now(); rm.plan(case(cards, [(f"b{n}", 3000) for n in range(8)]), DAY); self.assertLess((datetime.datetime.now() - t).total_seconds(), 20)
        with self.assertRaisesRegex(rm.Problem, "at most"): rm.plan(case(cards + [card("X")]), DAY)

    def test_bad_cases_are_refused(self):
        for c in (card(fee="95"), card(fee=-1), card(fee=float("nan")), card(fee=True), card(status="maybe"), card(typo=1), card(earn=[{"buckets": ["zz"], "units": 1}]),
                  card(base={"units": 1, "per": 0}), {"name": "A", "status": "held", "base": {"units": 1}, "annual_fee": 0}):
            with self.assertRaises(rm.Problem, msg=c): rm.plan(case([c]), DAY)


class Support(unittest.TestCase):
    def test_every_number_is_graded(self):
        f = rm.Facts(DAY); u = "https://bank.example/terms"
        for n, x in enumerate([5, {"value": 5, "source": u}, {"value": 5, "source": u, "as_of": "2026-12-01"}, {"value": 5, "source": u, "as_of": "2026-01-01"}, {"value": 5, "source": "user"}, {"value": 5, "source": "estimate"}, {"value": 5, "source": "I know it", "as_of": "2026-12-01"}]): f.num(x, n)
        self.assertEqual([x["status"] for x in f.log.values()], ["unverified", "unverified", "sourced", "stale", "from the person", "estimate", "unverified"])
        for bad in ({"value": 5, "source": u, "as_of": "2027-01-01"}, {"value": 5, "source": u, "as_of": "May"}, {"value": 5, "url": u}):
            with self.assertRaises(rm.Problem): f.num(bad, "x")

    GOOD = "Keep the flat card and add the everyday card: about $871 a year, $288 more than now. Bonus of 50,000 points is unverified. The seats give 1.8 cents a point. This is not financial, legal or tax advice."

    def test_draft_check(self):
        go = lambda d, c="us": rm.check(load(c), d, DAY); self.assertEqual(go(self.GOOD)["fix"], []); self.assertTrue(go(self.GOOD + " See https://a.example/9999% on 2027-03-01, in 3 steps. About $1.6k.")["ok"])
        for bad, word in ((self.GOOD + " You also get $425.", "425"), (self.GOOD + " Approval is guaranteed.", "promise"), (self.GOOD.replace("unverified", "great"), "unverified"), (self.GOOD.split("This is not")[0], "advice")):
            r = go(bad); self.assertFalse(r["ok"]); self.assertEqual(len(r["fix"]), 1, r); self.assertIn(word, r["fix"][0])

    def test_page(self):
        c = load("us"); c["cards"][0]["name"] = "<script>x"; h = page.page(rm.plan(c, DAY)); self.assertNotIn("<script", h); self.assertIn("871", h); self.assertIn("Check these before acting", h)
        self.assertIn("Is it worth using", page.page(rm.plan({**load("us"), "cards": []}, DAY)))

    def test_command_line(self):
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t); (t / "d.md").write_text("Worth $123,456."); run = lambda *a: subprocess.run([sys.executable, S / "scripts/rewards_math.py", *a], capture_output=True, text=True, encoding="utf-8")
            r = run("plan", S / "references/example-us.json", "--out", t / "p.html"); self.assertEqual(r.returncode, 0, r.stderr); json.loads(r.stdout); self.assertTrue((t / "p.html").exists())
            self.assertEqual(run("check", S / "references/example-us.json", t / "d.md").returncode, 1); (t / "c.json").write_text("{}"); r = run("plan", t / "c.json"); self.assertIn("Ask first", r.stderr); self.assertNotIn("Traceback", r.stderr)


class Files(unittest.TestCase):
    def test_writing_rules(self):
        s = (S / "SKILL.md").read_text("utf-8"); self.assertLess(len(s.splitlines()), 500); self.assertIn("\nname: credit-card-rewards-advisor\n", s); self.assertLessEqual(len(re.search(r"description: (.*)", s)[1]), 1024)
        for f in [*S.rglob("*.md"), *S.rglob("*.py"), *S.rglob("*.json"), P / "README.md"]: self.assertNotRegex(f.read_text("utf-8"), "[\u2013\u2014]", f)
        for f in re.findall(r"`((?:references|scripts)/[\w.-]+)`", s): self.assertTrue((S / f).exists(), f)

    def test_no_fixed_offers_in_the_guides(self):
        for f in ("us-track", "global-track"): self.assertNotRegex((S / f"references/{f}.md").read_text("utf-8"), r"(?i)\bAPR\b|\d[\d,]* (?:bonus )?(?:points|miles)\b|\b1:1\b|\$\d")


if __name__ == "__main__":
    unittest.main()
