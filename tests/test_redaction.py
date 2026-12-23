import hashlib, io, json, os, pathlib, re, subprocess, sys, tempfile, unittest, zipfile
import docx, pymupdf, pypdf
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
ROOT = pathlib.Path(__file__).parent.parent
SCRIPTS = ROOT / "plugins/legal-document-redaction/skills/legal-document-redaction/scripts"
SAMPLES = ROOT / "tests/samples"
COURT_PDF = pathlib.Path(os.environ.get("COURT_PDF") or pathlib.Path.home() / "shadow-shield-test-docs/downloaded/doj-martinez-indictment-2014.pdf")
sys.path.insert(0, str(SCRIPTS))
from detect import Engine, Rules, RulesError
SSN, DOB, ACCT, CARD = "219-09-9999", "04/11/1961", "00123456789", "4111 1111 1111 1111"

def auto(text, **rules):
    e = Engine(Rules.load(rules))
    for s in reversed(e.find(text)[0]): text = text[:s.start] + s.replacement + text[s.end:]
    return text

class Rule(unittest.TestCase):
    def test_answer_key(self):
        """Same results as the Shadow Shield engine on its own sample set, apart from the new types."""
        key = (SAMPLES / "ANSWER-KEY-expected-redactions.txt").read_text()
        e = dict(matter_codes=["M-####-###"], keywords=["Project Titan", "Project Bluebird"])
        for f in sorted((SAMPLES / "txt").glob("*.txt")):
            got = re.sub(r"\[REDACTED:DATE_OF_BIRTH\]", DOB, auto(f.read_text(), **e))
            for line in filter(str.strip, got.splitlines()):
                self.assertIn(" ".join(line.split()), " ".join(key.split()), f.name)
    def test_should_find(self):
        for text, kind in [("SSN: 219099999", "SSN"), ("SSN 219\u201109\u20119999", "SSN"), ("219-09-\n9999", "SSN"), ("EIN 12-3456789", "TAX_ID"),
            ("Taxpayer Identification Number: 12-3456789", "TAX_ID"), ("ITIN 912-70-1234", "TAX_ID"), ("Account No. 00123456789", "BANK_ACCOUNT"),
            ("account number is 1234-5678-90", "BANK_ACCOUNT"), ("IBAN GB82 WEST 1234 5698 7654 32", "BANK_ACCOUNT"), ("routing number: 021000021", "ROUTING_NUMBER"),
            ("DOB: 4/11/61", "DATE_OF_BIRTH"), ("born on 11 April 1961", "DATE_OF_BIRTH"), ("D.O.B. 1961-04-11", "DATE_OF_BIRTH"), ("Date of Birth:\nApril 11, 1961", "DATE_OF_BIRTH"),
            ("Driver's License No. D1234567", "ID_NUMBER"), ("passport number 512345678", "ID_NUMBER"), ("+44 20 7946 0958", "PHONE"), ("+1 (415) 555-0132", "PHONE"),
            ("card 4111111111111111", "CREDIT_CARD")]:
            with self.subTest(text): self.assertIn(f"[REDACTED:{kind}]", auto(text))
    def test_should_leave(self):
        for text in ["Case No. 1:26-cv-04417", "42 U.S.C. 408(a)(7)(B)", "987 65 4321", "Filed 10/20/2026", "on account of the delay", "account dated 10/20/2026",
                     "Bates DELG-000123", "He was born in Texas", "$185,000.00", "123-45 6789"]:
            with self.subTest(text): self.assertEqual(auto(text), text)
    def test_court(self):
        out = auto(f"SSN {SSN}, DOB {DOB}, account 00123456789, EIN 12-3456789, card {CARD}, a@b.com, Sophie Pham, born April 11, 1961, account 12345",
                   mode="court", names=[{"name": "Sophie Pham", "minor": True}])
        self.assertEqual(out, "SSN XXX-XX-9999, DOB XX/XX/1961, account XXXX6789, EIN XXXXX6789, card XXXX1111, a@b.com, S.P., born XX/XX/1961, account XXXX")
    def test_court_name_inside_email(self):
        self.assertNotIn("Pham", auto("write to pham@x.com", mode="court", names=["Pham"]))
    def test_overlap_removes_tail(self):
        self.assertNotIn("Ltd", auto("Acme Blue Ltd", keywords=["Acme Blue"], names=["Blue Ltd"]))
    def test_quotes_and_accents(self):
        self.assertEqual(auto("O\u2019Brien, Titan\u00f6l, M\u00dcLLER", names=[{"name": "O'Brien", "as": "X1"}, {"name": "M\u00fcller", "as": "X2"}], keywords=["Titan"]), "X1, Titan\u00f6l, X2")
    def test_bad_rules(self):
        for bad in [{"name": []}, {"names": [" "]}, {"matter_codes": ["ABC"]}, {"mode": "x"}, {"names": "Bob"}, {"names": [{"name": "A", "as": "P"}, {"name": "B", "as": "P"}]}]:
            with self.subTest(bad), self.assertRaises(RulesError): Rules.load(bad)
    def test_speed(self):
        import time
        for text in ["QmFz" * 20000, " " * 60000, "1 " * 30000, "Aa " * 30000, "account " * 10000, "+1" + "2-" * 20000]:
            t = time.time(); auto(text, names=["Project Titan"]); self.assertLess(time.time() - t, 4, text[:10])

class Cli(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory(); self.d = pathlib.Path(self.t.name); self.inp = self.d / "in"; self.inp.mkdir(); self.n = 0
    def tearDown(self): self.t.cleanup()
    def cli(self, *a): return subprocess.run([sys.executable, str(SCRIPTS / "redact.py"), *map(str, a)], capture_output=True, text=True)
    def rules(self, **r):
        p = self.d / "rules.json"; p.write_text(json.dumps(r)); return p
    def scan(self, *a, code=0, **r):
        p = self.cli("scan", self.inp, "--rules", self.rules(**r), *a); self.assertEqual(p.returncode, code, p.stdout + p.stderr); return json.loads(p.stdout)
    def redact(self, *a, code=0, **r):
        self.n += 1; self.out = self.d / f"out{self.n}"
        p = self.cli("redact", self.inp, "--rules", self.rules(**r), "--out", self.out, *a); self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        return json.loads(p.stdout) if p.stdout else p.stderr
    def raw(self, f):
        """Everything stored in the file, through tools the skill does not use."""
        if f.suffix == ".docx":
            z = zipfile.ZipFile(f); return "\n".join(z.read(n).decode("utf8", "ignore") + re.sub("<[^>]+>", "", z.read(n).decode("utf8", "ignore")) for n in z.namelist())
        r = pypdf.PdfReader(f); out = [str(r.metadata), str(r.trailer["/Root"])] + [p.extract_text() for p in r.pages]
        for p in r.pages: out.append(str(p.get("/Annots")))
        for i in range(1, r.xref_id_range if hasattr(r, "xref_id_range") else 400):
            try:
                o = r.get_object(i); out.append(str(o)); out.append(o.get_data().decode("latin1"))
            except Exception: pass
        return "\n".join(map(str, out))

    # ---- Word
    def hard_docx(self, tracked=True):
        d = docx.Document(); d.core_properties.author = "Eleanor Hargrove"; d.core_properties.title = "Hargrove"
        p = d.add_paragraph("SSN "); [p.add_run(x) for x in ("219", "-0", "9-99", "99")]; p.add_run(" tail stays")
        p = d.add_paragraph(); p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:t>219</w:t><w:noBreakHyphen/><w:t>09</w:t><w:noBreakHyphen/><w:t>9999</w:t></w:r>'))
        d.sections[0].header.paragraphs[0].text = "Header: Eleanor Hargrove"; d.sections[0].footer.paragraphs[0].text = f"Footer {SSN}"
        d.add_table(1, 1).cell(0, 0).text = "cell e@hargrove.com"
        r = d.add_paragraph().add_run("vanishsecret"); r.font.hidden = True
        r = d.add_paragraph("Cover: ").add_run("blackedsecret"); r.font.highlight_color = 1
        d.add_paragraph(f"Account No. {ACCT}"); d.add_paragraph(f"later {ACCT} again")
        rid = d.part.relate_to("mailto:eleanor@hargrove.com?subject=x", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", is_external=True)
        d.add_paragraph()._p.append(parse_xml(f'<w:hyperlink {nsdecls("w","r")} r:id="{rid}" w:tooltip="Eleanor Hargrove"><w:r><w:t>email her</w:t></w:r></w:hyperlink>'))
        if tracked:
            p = d.add_paragraph("price "); p._p.append(parse_xml(f'<w:del {nsdecls("w")} w:id="9" w:author="Zed Author"><w:r><w:delText>deletedsecret</w:delText></w:r></w:del>'))
            p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="10" w:author="Zed Author"><w:r><w:t>insertedkeep</w:t></w:r></w:ins>'))
        c = d.add_paragraph(); run = c.add_run("commented"); d.add_comment(run, text="commentsecret", author="Zed Author", initials="ZA")
        d.save(self.inp / "a.docx")
    NAMES = [{"name": "Eleanor Hargrove", "aliases": ["Hargrove"]}]
    def test_docx_everything(self):
        self.hard_docx(); s = self.scan(names=self.NAMES)["files"][0]
        self.assertEqual(s["risk"], "High"); self.assertTrue(s["failed_redactions"])
        for k in ("tracked changes", "comments", "hidden text"): self.assertIn(k, s["hidden_data"])
        refused = self.redact(code=1, names=self.NAMES); self.assertIn("tracked changes", refused["not_processed"][0]["reason"]); self.assertFalse(list((self.out / "clean").iterdir()))
        self.redact("--accept-changes", names=self.NAMES); f = self.out / "clean/a.docx"; raw = self.raw(f)
        for bad in (SSN, "219", ACCT, "argrove", "vanishsecret", "blackedsecret", "deletedsecret", "commentsecret", "Zed"): self.assertNotIn(bad, raw, bad)
        self.assertNotIn("9999", zipfile.ZipFile(f).read("word/document.xml").decode())
        text = "\n".join(p.text for p in docx.Document(f).paragraphs)
        for good in ("tail stays", "insertedkeep", "commented", "email her", "[REDACTED:SSN]", "Cover: [REDACTED]"): self.assertIn(good, text)
    def test_docx_deleted_paragraph_mark(self):
        d = docx.Document(); p = d.add_paragraph("one "); d.add_paragraph("two"); d.add_paragraph("three")
        p._p.get_or_add_pPr().append(parse_xml(f'<w:rPr {nsdecls("w")}><w:del w:id="1" w:author="x"/></w:rPr>')); d.save(self.inp / "a.docx")
        self.redact("--accept-changes"); self.assertEqual([p.text for p in docx.Document(self.out / "clean/a.docx").paragraphs], ["one two", "three"])
    def test_docx_embedded_refused(self):
        docx.Document().save(self.inp / "a.docx")
        with zipfile.ZipFile(self.inp / "a.docx", "a") as z: z.writestr("word/embeddings/book.xlsx", "x")
        self.assertIn("embedded", self.redact(code=1)["not_processed"][0]["reason"])
    def test_docx_custom_xml_and_thumbnail_removed(self):
        docx.Document().save(self.inp / "a.docx")
        with zipfile.ZipFile(self.inp / "a.docx", "a") as z: z.writestr("customXml/item1.xml", "<a>customsecret</a>"); z.writestr("docProps/thumbnail.jpeg", "x")
        self.redact(); self.assertNotIn("customsecret", self.raw(self.out / "clean/a.docx")); docx.Document(self.out / "clean/a.docx")
        self.assertFalse([n for n in zipfile.ZipFile(self.out / "clean/a.docx").namelist() if n.startswith(("customXml", "docProps"))])

    # ---- PDF
    def pdf(self, build, name="a.pdf"):
        d = pymupdf.open(); p = d.new_page(); build(d, p); d.save(self.inp / name)
    def test_pdf_removed_and_neighbours_kept(self):
        def b(d, p):
            for i, t in enumerate(["line above stays", f"x SSN {SSN}, next", "line below stays"]): p.insert_text((72, 100 + i * 11), t, fontsize=10)
        self.pdf(b); self.redact(); raw = self.raw(self.out / "clean/a.pdf"); self.assertNotIn(SSN, raw)
        text = pypdf.PdfReader(self.out / "clean/a.pdf").pages[0].extract_text()
        for t in ("line above stays", "line below stays", "x SSN", ", next", "[REDACTED:SSN]"): self.assertIn(t, text)
    def test_pdf_failed_redactions(self):
        def b(d, p):
            p.insert_text((72, 100), "Witness: coveredsecret end"); r = p.search_for("coveredsecret")[0]; p.draw_rect(r, fill=(0, 0, 0))
            p.insert_text((72, 140), "Second: pendingsecret end"); p.add_redact_annot(p.search_for("pendingsecret")[0])
            p.insert_text((72, 180), "Third: highlightsecret end"); a = p.add_highlight_annot(p.search_for("highlightsecret")[0]); a.set_colors(stroke=(0, 0, 0)); a.update()
            p.insert_text((72, 220), "Fourth: squaresecret end"); a = p.add_rect_annot(p.search_for("squaresecret")[0]); a.set_colors(stroke=(0, 0, 0), fill=(0, 0, 0)); a.update()
            r = pymupdf.Rect(60, 240, 300, 265); p.draw_rect(r, fill=(0, 0, 0)); p.insert_text((72, 256), "white heading stays", color=(1, 1, 1))
            p.insert_text((72, 300), "yellowstays here"); p.add_highlight_annot(p.search_for("yellowstays")[0])
        self.pdf(b); s = self.scan()["files"][0]; self.assertEqual(s["risk"], "High"); self.assertEqual(len(s["failed_redactions"]), 2)
        self.redact(); raw = self.raw(self.out / "clean/a.pdf")
        for w in ("covered", "pending", "highlight", "square"): self.assertNotIn(w + "secret", raw)
        for w in ("Witness", "Second", "Third", "Fourth", "white heading stays", "yellowstays"): self.assertIn(w, raw)
    def test_pdf_clean_redaction_not_flagged(self):
        def b(d, p):
            p.insert_text((72, 100), "Name: gone here"); p.add_redact_annot(p.search_for("gone")[0], fill=(0, 0, 0)); p.apply_redactions()
        self.pdf(b); self.assertNotIn("failed_redactions", self.scan()["files"][0])
    def test_pdf_hidden_copies(self):
        def b(d, p):
            p.insert_text((72, 100), f"Body {SSN}"); d.set_metadata({"author": "Eleanor Hargrove", "title": SSN}); d.set_toc([[1, "Hargrove " + SSN, 1]])
            d.embfile_add("x.txt", b"attachsecret"); p.add_text_annot((300, 300), "notesecret " + SSN)
            p.insert_link({"kind": pymupdf.LINK_URI, "from": pymupdf.Rect(72, 90, 200, 110), "uri": "mailto:e@hargrove.com"})
            w = pymupdf.Widget(); w.field_name = "f"; w.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT; w.rect = pymupdf.Rect(72, 200, 300, 220); w.field_value = "Card " + CARD; p.add_widget(w)
            d.set_xml_metadata(f"<x>{SSN}</x>"); x = d.get_new_xref(); d.update_object(x, f"<</Type/StructTreeRoot/ActualText({SSN})>>"); d.xref_set_key(d.pdf_catalog(), "StructTreeRoot", f"{x} 0 R")
        self.pdf(b); self.redact(names=self.NAMES); raw = self.raw(self.out / "clean/a.pdf")
        for w in (SSN, "argrove", "attachsecret", "notesecret", CARD, "mailto"): self.assertNotIn(w, raw, w)
    def test_pdf_faulty_library_refused(self):
        code = ("import sys; sys.path.insert(0, sys.argv[1]); import pdf_file, common; pdf_file.library_problem = lambda: 'moves nearby text'\n"
                "import pymupdf; d = pymupdf.open(); d.new_page(); f = pdf_file.PdfFile(d.tobytes())\ntry: f.clean(False)\nexcept common.Refused as e: print(e)")
        self.assertIn("moves nearby", subprocess.run([sys.executable, "-c", code, str(SCRIPTS)], capture_output=True, text=True).stdout)
    def test_pdf_rotated(self):
        for angle in (90, 180, 270):
            def b(d, p):
                p.insert_text((72, 100), f"keep SSN {SSN} also"); p.insert_text((72, 140), "Marked: pendingsecret end"); p.add_redact_annot(p.search_for("pendingsecret")[0]); p.set_rotation(angle)
            self.pdf(b)
            with self.subTest(angle):
                self.redact(); raw = self.raw(self.out / "clean/a.pdf"); self.assertNotIn(SSN, raw); self.assertNotIn("pendingsecret", raw)
                for w in ("keep", "also", "Marked", "end"): self.assertIn(w, raw)
    def test_pdf_refusals(self):
        def scan(d, p):
            q = pymupdf.open(); s = q.new_page(); s.insert_text((72, 100), SSN); p.insert_image(p.rect, pixmap=s.get_pixmap()); 
        def off(d, p): p.insert_text((72, 100), "ok"); p.insert_text((2000, 100), "outside " + SSN)
        def layer(d, p): p.insert_text((72, 100), "x", oc=d.add_ocg("L", on=False))
        for build, why in ((scan, "scanned"), (off, "outside"), (layer, "hidden layers")):
            self.pdf(build)
            with self.subTest(why): self.assertIn(why, self.redact(code=1)["not_processed"][0]["reason"])
        d = pymupdf.open(); d.new_page(); d.save(self.inp / "a.pdf", encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="x", owner_pw="y"); self.assertIn("password", self.redact(code=1)["not_processed"][0]["reason"])
        (self.inp / "a.pdf").write_bytes(b"junk"); self.redact(code=1)
    @unittest.skipUnless(COURT_PDF.is_file(), "real court PDF is not kept in this repo; set COURT_PDF to its path")
    def test_real_court_pdf(self):
        (self.inp / "d.pdf").write_bytes(COURT_PDF.read_bytes())
        before = pypdf.PdfReader(self.inp / "d.pdf"); name = "Martinez"; self.assertIn(name.lower(), "".join(p.extract_text() for p in before.pages).lower())
        self.redact(names=[name]); after = pypdf.PdfReader(self.out / "clean/d.pdf"); self.assertNotIn(name.lower(), "".join(p.extract_text() for p in after.pages).lower()); self.assertEqual(len(before.pages), len(after.pages))

    # ---- workflow
    def test_nothing_sensitive_printed_or_reported(self):
        self.hard_docx(tracked=False); (self.inp / "n.txt").write_text(f"DOB {DOB} at 88 Linden Court. Mr. Zorblatt. {CARD}")
        s = json.dumps(self.scan(names=self.NAMES)); r = json.dumps(self.redact(names=self.NAMES)); reports = (self.out / "report.md").read_text() + (self.out / "redaction-log.csv").read_text()
        for v in (SSN, DOB, ACCT, CARD, "argrove", "Linden", "Zorblatt", "secret"):
            for o in (s, r, reports): self.assertNotIn(v, o, v)
    def test_originals_untouched_and_no_overwrite(self):
        f = self.inp / "a.txt"; f.write_text(SSN); h = hashlib.sha256(f.read_bytes()).digest(); self.redact(); self.assertEqual(h, hashlib.sha256(f.read_bytes()).digest())
        self.assertEqual(self.cli("redact", self.inp, "--out", self.out).returncode, 2)
    def test_file_name_leak(self):
        (self.inp / "Hargrove_engagement.txt").write_text("hi"); (self.inp / "Hargrove").mkdir(); (self.inp / "Hargrove/ok.txt").write_text("x")
        r = self.redact(names=self.NAMES); self.assertNotIn("argrove", json.dumps(r["clean_files"]) + (self.out / "report.md").read_text()); self.assertEqual(len(r["clean_files"]), 2)
    def test_decisions(self):
        (self.inp / "a.txt").write_text("Lives at 88 Linden Court. Again 88 Linden Court."); (self.inp / "b.txt").write_text("88 linden court")
        items = self.scan()["files"]; i = [x for f in items for x in f.get("needs_decision", [])]; ident = next(x["id"] for f in items if f["file"] == "a.txt" for x in f["needs_decision"])
        self.redact(redact_ids=[ident]); self.assertEqual((self.out / "clean/a.txt").read_text().count("[REDACTED:ADDRESS]"), 2); self.assertIn("REDACTED", (self.out / "clean/b.txt").read_text())
        self.redact(keep_ids=[ident]); self.assertIn("Linden", (self.out / "clean/a.txt").read_text())
        self.assertIn("match nothing", self.redact(code=2, redact_ids=["deadbeef"]))
    def test_stand_ins_consistent_and_restorable(self):
        d = docx.Document(); d.add_paragraph("Hargrove v. Acme Corp"); d.save(self.inp / "a.docx"); (self.inp / "b.txt").write_text("Eleanor Hargrove owes Acme Corp")
        r = self.redact(names=self.NAMES + [{"name": "Acme Corp", "kind": "company"}]); self.assertEqual((self.out / "clean/b.txt").read_text(), "Person A owes Company A")
        self.assertEqual(docx.Document(self.out / "clean/a.docx").paragraphs[0].text, "Person A v. Company A")
        key = r["private_name_key"]; self.assertEqual(pathlib.Path(key).stat().st_mode & 0o777, 0o600)
        for n in ("a.docx", "b.txt"): self.assertEqual(self.cli("restore", self.out / "clean" / n, "--key", key, "--out", self.d / n).returncode, 0)
        self.assertEqual((self.d / "b.txt").read_text(), "Eleanor Hargrove owes Acme Corp"); self.assertEqual(docx.Document(self.d / "a.docx").paragraphs[0].text, "Eleanor Hargrove v. Acme Corp")
    def test_stand_in_clash(self):
        (self.inp / "a.txt").write_text("Person A met Hargrove"); self.assertIn("already appears", self.redact(code=2, names=self.NAMES))
    def test_folder_ranking(self):
        for n, t in (("low", "nothing"), ("mid", "a@b.com"), ("high", SSN)): (self.inp / f"{n}.txt").write_text(t)
        (self.inp / "z.xlsx").write_text("x"); s = self.scan(); self.assertEqual([f["file"] for f in s["files"]], ["high.txt", "mid.txt", "low.txt"]); self.assertEqual(s["not_supported"]["count"], 1)
    def test_masked_text(self):
        (self.inp / "a.txt").write_text(f"SSN {SSN} for Hargrove, call Bob"); s = self.scan("--masked-text", self.d / "m", names=self.NAMES, mode="court")
        text = pathlib.Path(next(iter(s["masked_text"]))).read_text(); self.assertEqual(text, "SSN [REDACTED:SSN] for Person A, call Bob")
if __name__ == "__main__": unittest.main()
