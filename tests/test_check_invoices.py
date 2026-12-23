import copy, csv, json, pathlib, subprocess, sys, tempfile, unittest
SCRIPT = pathlib.Path(__file__).parent.parent / "plugins/invoice-extract-and-review/skills/invoice-extract-and-review/scripts/check_invoices.py"
REC = json.loads((SCRIPT.parent.parent / "references/fields.md").read_text().split("```json")[1].split("```")[0])[0]
class T(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory(); self.l = self.d.name + "/l.csv"
    def tearDown(self): self.d.cleanup()
    def cli(self, *a, recs=None):
        return subprocess.run([sys.executable, str(SCRIPT), "--ledger", self.l, "--today", "2026-03-10", *a],
                              input=json.dumps(recs), capture_output=True, text=True)
    def go(self, *a, **change):
        r = copy.deepcopy(REC); r.update(change); p = self.cli(*a, recs=[r])
        self.assertEqual(p.returncode, 0, p.stderr); return json.loads(p.stdout)[0]
    def rows(self): return list(csv.DictReader(open(self.l)))
    def test_clean_ready(self): self.assertEqual(self.go()["status"], "ready")
    def test_flags(self):
        for change, text in [({"invoice_number": None}, "missing invoice number"), ({"total_amount": 230}, "parts add to"),
            ({"subtotal": 210, "total_amount": 230}, "lines add to"), ({"due_date": "2026-03-05"}, "overdue"),
            ({"due_date": "2026-02-01"}, "before issue"), ({"currency": "NGN"}, "limit was not applied"),
            ({"uncertain_fields": ["due_date"]}, "uncertain: due_date"), ({"total_amount": "abc"}, "invalid total"),
            ({"issue_date": "01/03/2026"}, "issue date"), ({"total_amount": -220}, "credit note"),
            ({"line_items": [{"quantity": 3, "unit_price": 50, "total": 200}]}, "line 1")]:
            with self.subTest(text):
                pathlib.Path(self.l).unlink(missing_ok=True); r = self.go(**change)
                self.assertEqual(r["status"], "needs_review"); self.assertIn(text, r["reasons"])
    def test_limit(self): self.assertIn("above review limit", self.go("--limit", "100")["reasons"])
    def test_rerun_not_logged_twice(self):
        self.go(); self.assertTrue(self.go()["already_logged"]); self.assertEqual(len(self.rows()), 1)
    def test_duplicates(self):
        self.go(); self.assertIn("possible duplicate", self.go(source="b.pdf", invoice_number="inv 104")["reasons"])
        self.assertIn("same vendor, date", self.go(source="c.pdf", invoice_number="X9")["reasons"])
    def test_account_change(self):
        self.go(); self.assertIn("payee account", self.go(source="b.pdf", invoice_number="2", account_last4="1111")["reasons"])
    def test_replace_then_decision_is_kept(self):
        rid = self.go(total_amount=230)["row_id"]; self.assertEqual(self.go("--replace")["status"], "ready")
        self.assertEqual(self.cli("--decide", rid, "approved", "--by", "Sam").returncode, 0)
        self.assertEqual(self.go("--replace", total_amount=1)["status"], "approved")
        self.assertEqual(self.rows()[0]["decided_by"], "Sam")
    def test_formula_neutralised(self):
        self.go(payment_terms="=HYPERLINK(1)"); self.assertEqual(self.rows()[0]["payment_terms"], "'=HYPERLINK(1)")
    def test_refuses_foreign_csv(self):
        pathlib.Path(self.l).write_text("a,b\n1,2\n"); self.assertNotEqual(self.cli(recs=[REC]).returncode, 0)
        self.assertEqual(pathlib.Path(self.l).read_text(), "a,b\n1,2\n")
if __name__ == "__main__": unittest.main()
