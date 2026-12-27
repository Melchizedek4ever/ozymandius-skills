"""Tests for the share-ready scripts. Each one builds its own files and runs the real command."""
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

import docx
import pymupdf
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "plugins/share-ready/skills/share-ready/scripts"
SHARED = ROOT / "plugins/legal-document-redaction/skills/legal-document-redaction/scripts"
REAL = Path.home() / "shadow-shield-test-docs/downloaded"
W = nsdecls("w")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def run_it(self, *args, code=0):
        p = subprocess.run([sys.executable, SCRIPTS / "ready.py", *map(str, args)], capture_output=True, text=True)
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        return json.loads(p.stdout) if p.stdout else p.stderr

    def pdf(self, name, pages, **meta):
        d = pymupdf.open()
        for text in pages:
            d.new_page().insert_text((72, 100), text)
        if meta:
            d.set_metadata(meta)
        d.save(self.d / name)
        return self.d / name

    def edit(self, path, change):
        d = pymupdf.open(path)
        change(d)
        data = d.tobytes()
        path.write_bytes(data)
        return path

    def word(self, name, paragraphs, change=None):
        d = docx.Document()
        for p in paragraphs:
            d.add_paragraph(p)
        if change:
            change(d)
        d.save(self.d / name)
        return self.d / name


class Shared(unittest.TestCase):
    def test_shared_files_match(self):
        for name in ("common.py", "word_file.py", "pdf_file.py"):
            self.assertEqual((SCRIPTS / name).read_bytes(), (SHARED / name).read_bytes(), f"{name} differs from the redaction skill")


class Word(Base):
    def tracked(self, d):
        d.core_properties.author = "Dana Secret"
        p = d.add_paragraph("Fee is ")._p
        p.append(parse_xml(f'<w:del {W} w:id="1" w:author="Dana Secret"><w:r><w:delText>98761</w:delText></w:r></w:del>'))
        p.append(parse_xml(f'<w:ins {W} w:id="2" w:author="Dana Secret"><w:r><w:t>750</w:t></w:r></w:ins>'))
        run = d.add_paragraph("Shown ").add_run("hidden words")
        run.font.hidden = True
        d.add_comment(d.paragraphs[0].runs, text="walk away quietly", author="Dana Secret")

    def test_check_and_clean(self):
        f = self.word("a.docx", ["Hello there"], self.tracked)
        digest = hashlib.sha256(f.read_bytes()).hexdigest()
        row = self.run_it("check", f)["files"][0]
        self.assertEqual((row["clean_removes"]["tracked changes"], row["clean_removes"]["comments"], row["clean_removes"]["hidden text"]), (2, 1, 1))
        refused = self.run_it("clean", f, "--out", self.d / "x", code=1)["files"][0]
        self.assertIn("tracked changes", refused["not_cleaned_because"])
        self.assertFalse(list((self.d / "x").iterdir()))
        row = self.run_it("clean", f, "--out", self.d / "y", "--accept-changes")["files"][0]
        with zipfile.ZipFile(row["saved_as"]) as z:
            everything = b"".join(z.read(n) for n in z.namelist())
        for secret in (b"Dana", b"98761", b"walk away", b"hidden words"):
            self.assertNotIn(secret, everything)
        self.assertEqual([p.text for p in docx.Document(row["saved_as"]).paragraphs], ["Hello there", "Fee is 750", "Shown "])
        self.assertEqual(hashlib.sha256(f.read_bytes()).hexdigest(), digest)

    def test_embedded_file_is_reported(self):
        f = self.word("a.docx", ["Hi"])
        with zipfile.ZipFile(f, "a") as z:
            z.writestr("word/embeddings/book.xlsx", b"all the salaries")
        self.assertTrue(any("embedded" in k for k in self.run_it("check", f)["files"][0]["needs_a_person"]))
        row = self.run_it("clean", f, "--out", self.d / "o")["files"][0]
        self.assertTrue(any("embedded" in k for k in row["still_needs_a_person"]))

    def test_black_highlight_refused(self):
        def black(d):
            d.add_paragraph().add_run("covered").font.highlight_color = docx.enum.text.WD_COLOR_INDEX.BLACK
        row = self.run_it("clean", self.word("a.docx", ["Hi"], black), "--out", self.d / "o", code=1)["files"][0]
        self.assertIn("readable under black", row["not_cleaned_because"])


class Pdf(Base):
    def test_clean(self):
        f = self.pdf("a.pdf", ["Visible words", "Second page"], author="Dana Secret", title="Draft 7")

        def dirty(d):
            d[0].add_text_annot((200, 200), "secret note")
            d[0].add_highlight_annot(d[0].search_for("Visible")[0])
            a = d[0].add_freetext_annot((72, 300, 300, 330), "typed answer")
            a.set_info(title="Dana Secret")
            a.update()
            d.embfile_add("pay.csv", b"secret salaries")
            d[1].insert_link({"kind": pymupdf.LINK_URI, "from": pymupdf.Rect(72, 90, 150, 105), "uri": "https://example.com/"})
            field = pymupdf.Widget()
            field.field_name, field.field_type, field.rect, field.field_value = "city", pymupdf.PDF_WIDGET_TYPE_TEXT, pymupdf.Rect(72, 200, 200, 220), "Accra"
            field.script_calc = "secret_total()"
            d[1].add_widget(field)
            d.set_toc([[1, "Start", 1]])
            d.xref_set_key(d.pdf_catalog(), "OpenAction", "<</S/JavaScript/JS(app.alert\\(1\\))>>")
            x = d.get_new_xref()
            d.update_object(x, "<<>>")
            d.update_stream(x, b"secret answers")
            form = int(d.xref_get_key(d.pdf_catalog(), "AcroForm")[1].split()[0]) if d.xref_get_key(d.pdf_catalog(), "AcroForm")[0] == "xref" else None
            d.xref_set_key(form or d.pdf_catalog(), "XFA" if form else "AcroForm/XFA", f"{x} 0 R")
        self.edit(f, dirty)
        d = pymupdf.open(f)                    # a second save on top keeps the first version inside
        d[1].insert_text((72, 400), "added later")
        d.saveIncr()
        d.close()
        seen = self.run_it("check", f)["files"][0]["clean_removes"]
        self.assertEqual((seen["comments and highlights"], seen["attached files"], seen["hidden second copy of the form (XFA)"]), (2, 1, 1))
        self.assertGreaterEqual(seen["scripts"], 2)
        self.assertGreaterEqual(seen["earlier saved versions of the file"], 1)
        row = self.run_it("clean", f, "--out", self.d / "o")["files"][0]
        self.assertIn("typed or drawn marks on the page (kept, check them)", row["still_needs_a_person"])
        d = pymupdf.open(row["saved_as"])
        raw = "\n".join(d.xref_object(x) for x in range(1, d.xref_length()))
        for secret in ("Dana", "secret", "Draft 7", "JavaScript", "pay.csv"):
            self.assertNotIn(secret, raw)
        self.assertNotIn(b"secret", b"".join(d.xref_stream(x) or b"" for x in range(1, d.xref_length()) if d.xref_is_stream(x)))
        self.assertEqual([w.field_value for w in d[1].widgets()], ["Accra"])
        self.assertEqual(d[1].get_links()[0]["uri"], "https://example.com/")
        self.assertEqual(d.get_toc(), [[1, "Start", 1]])
        self.assertNotIn("clean_removes", self.run_it("check", row["saved_as"])["files"][0])

    @unittest.skipUnless(REAL.is_dir(), "real documents are only on the author's computer")
    def test_real_documents(self):
        rows = self.run_it("clean", REAL, "--out", self.d / "o")["files"]
        self.assertTrue(rows)
        for row in rows:
            self.assertNotIn("clean_removes", self.run_it("check", row["saved_as"])["files"][0])

    def test_covered_text_refused(self):
        f = self.edit(self.pdf("a.pdf", ["Name is Bob Stone"]), lambda d: d[0].draw_rect(d[0].search_for("Bob Stone")[0], fill=(0, 0, 0)))
        self.assertTrue(any("under a black box" in k for k in self.run_it("check", f)["files"][0]["needs_a_person"]))
        self.assertIn("black", self.run_it("clean", f, "--out", self.d / "o", code=1)["files"][0]["not_cleaned_because"])

    def test_bad_files(self):
        (self.d / "in").mkdir()
        (self.d / "in/broken.pdf").write_bytes(b"junk")
        (self.d / "in/broken.docx").write_bytes(b"junk")
        (self.d / "in/sheet.xlsx").write_bytes(b"x")
        d = pymupdf.open()
        d.new_page()
        d.save(self.d / "in/locked.pdf", encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="a", owner_pw="b")
        out = self.run_it("check", self.d / "in", code=1)
        self.assertEqual(len([r for r in out["files"] if "not_checked_because" in r]), 3)
        self.assertEqual(out["not_supported"], ["sheet.xlsx"])
        self.assertIn("not found", self.run_it("check", self.d / "nope", code=2))

    def test_never_overwrites(self):
        f = self.pdf("a.pdf", ["x"])
        self.assertIn("not empty", self.run_it("clean", f, "--out", self.d, code=2))
        self.assertIn("already exists", self.run_it("merge", f, f, "--out", f, code=2))


class Compare(Base):
    def differ(self, a, b, *more):
        self.n = getattr(self, "n", 0) + 1
        return self.run_it("compare", a, b, "--out", self.d / f"r{self.n}.html", "--show-text", *more)

    def test_word_change(self):
        text = ["The fee is $900 per month.", "Notice is 30 days.", "Governing law is Ghana."]
        a, b = self.word("a.docx", text), self.word("b.docx", [text[0].replace("900", "950"), *text[1:], "New clause."])
        out = self.differ(a, b)
        self.assertEqual([(c["type"], c["old"], c["new"]) for c in out["list"]], [("changed", "$900", "$950"), ("added", "", "New clause.")])
        self.assertEqual(out["list"][0]["new_place"], "paragraph 1")
        page = Path(out["report"]).read_text()
        self.assertIn("<del>$900</del>", page)
        self.assertNotIn("list", self.run_it("compare", a, b, "--out", self.d / "quiet.html"))

    def test_small_words_are_caught(self):
        a, b = self.word("a.docx", ["The tenant shall not sublet, re-sign or assign."]), self.word("b.docx", ["The tenant shall sublet, resign or assign."])
        self.assertEqual([(c["old"], c["new"]) for c in self.differ(a, b)["list"]], [("not", ""), ("re-sign", "resign")])

    def test_word_against_pdf(self):
        text = "The supplier delivers the goods to the buyer. The buyer pays within thirty days of the invoice date. " * 3
        a = self.word("a.docx", [text])
        d = pymupdf.open()
        d.new_page().insert_textbox((72, 72, 260, 700), text.replace("thirty", "sixty", 1))
        d.save(self.d / "b.pdf")
        self.assertEqual([(c["old"], c["new"]) for c in self.differ(a, self.d / "b.pdf")["list"]], [("thirty", "sixty")])

    def test_same_and_escaped(self):
        a, b = self.word("a.docx", ["\u201cQuoted\u201d text"]), self.word("b.docx", ['"Quoted" text'])
        self.assertEqual(self.differ(a, b)["differences"], 0)
        c = self.word("c.docx", ['"Quoted" <script>alert(1)</script> text'])
        self.assertNotIn("<script>", Path(self.differ(a, c)["report"]).read_text())

    def test_tracked_changes_noted(self):
        def tracked(d):
            d.add_paragraph("Fee ")._p.append(parse_xml(f'<w:del {W} w:id="1"><w:r><w:delText>900</w:delText></w:r></w:del>'))
        out = self.differ(self.word("a.docx", ["Hi"], tracked), self.word("b.docx", ["Hi", "Fee"]))
        self.assertEqual(out["differences"], 0)
        self.assertIn("tracked changes", out["notes"][0])

    def test_blank_page_is_flagged(self):
        a = self.pdf("a.pdf", ["Words here", ""])
        self.assertTrue(any("NOT compared" in n for n in self.differ(a, a)["notes"]))
        self.assertIn("no readable text", self.run_it("compare", a, self.pdf("b.pdf", [""]), "--out", self.d / "z.html", code=2))

    def test_long_documents(self):
        import random
        import time
        r = random.Random(1)
        words = "the of to and party agreement shall notice term fee service date client provider any all".split()
        text = [" ".join(r.choice(words) for _ in range(14)) + f" {i}." for i in range(4000)]
        new = list(text)
        for i in range(0, 4000, 100):
            new[i] = "different " + new[i]
        (self.d / "a.txt").write_text("\n".join(text))
        (self.d / "b.txt").write_text("\n".join(new))
        start = time.time()
        self.assertEqual(self.differ(self.d / "a.txt", self.d / "b.txt")["added"], 40)
        self.assertLess(time.time() - start, 20)


class Align(unittest.TestCase):
    def test_against_known_shortest(self):
        """The alignment must be valid and as short as the textbook table method."""
        import random
        sys.path.insert(0, str(SCRIPTS))
        from compare import align
        r = random.Random(7)
        for _ in range(1500):
            a, b = [[r.choice("abc") for _ in range(r.randrange(9))] for _ in "ab"]
            ops = align(a, b)
            self.assertEqual(([x for o in ops for x in a[o[1]:o[2]]], [x for o in ops for x in b[o[3]:o[4]]]), (a, b))
            self.assertTrue(all(a[o[1]:o[2]] == b[o[3]:o[4]] for o in ops if o[0] == "equal"))
            row = [0] * (len(b) + 1)
            for x in a:
                last = row[:]
                for j, y in enumerate(b, 1):
                    row[j] = last[j - 1] + 1 if x == y else max(last[j], row[j - 1])
            self.assertEqual(sum(o[2] - o[1] for o in ops if o[0] == "equal"), row[-1], (a, b))


class Pages(Base):
    def test_merge_then_split(self):
        a = self.edit(self.pdf("a.pdf", ["A1", "A2"]), lambda d: (d.set_toc([[1, "Intro", 2]]), d[1].set_rotation(90)))
        b = self.pdf("b.pdf", ["B1", "B2", "B3"], author="Dana Secret")
        out = self.run_it("merge", a, b, "--out", self.d / "all.pdf")
        self.assertEqual(out["pages"], 5)
        d = pymupdf.open(self.d / "all.pdf")
        self.assertEqual([p.get_text().strip() for p in d], ["A1", "A2", "B1", "B2", "B3"])
        self.assertEqual(d.get_toc(), [[1, "a", 1], [2, "Intro", 2], [1, "b", 3]])
        self.assertFalse(d.metadata["author"])
        out = self.run_it("split", self.d / "all.pdf", "--pages", "1-2,4-", "--out", self.d / "s")
        self.assertEqual([Path(p).name for p in out["saved_as"]], ["all-p001-002.pdf", "all-p004-005.pdf"])
        self.assertEqual(out["pages_not_in_any_part"], [3])
        part = pymupdf.open(out["saved_as"][1])
        self.assertNotIn("A1", "".join((part.xref_stream(x) or b"").decode("latin-1") for x in range(1, part.xref_length()) if part.xref_is_stream(x)))
        self.assertEqual(len(self.run_it("split", self.d / "all.pdf", "--every", 2, "--out", self.d / "t")["saved_as"]), 3)
        for bad in ("0-2", "3-9", "2-1", "x"):
            self.run_it("split", self.d / "all.pdf", "--pages", bad, "--out", self.d / "u", code=2)

    def test_merge_keeps_forms(self):
        def form(value):
            def add(d):
                f = pymupdf.Widget()
                f.field_name, f.field_type, f.rect, f.field_value = "name", pymupdf.PDF_WIDGET_TYPE_TEXT, pymupdf.Rect(72, 200, 200, 220), value
                d[0].add_widget(f)
            return add
        a, b = self.edit(self.pdf("a.pdf", ["A"]), form("Ama")), self.edit(self.pdf("b.pdf", ["B"]), form("Kofi"))
        self.run_it("merge", a, b, "--out", self.d / "all.pdf")
        d = pymupdf.open(self.d / "all.pdf")
        self.assertEqual([w.field_value for p in d for w in p.widgets()], ["Ama", "Kofi"])

    def test_bates(self):
        a = self.edit(self.pdf("a.pdf", ["A1", "A2"]), lambda d: d[1].set_rotation(90))
        out = self.run_it("number", a, self.pdf("b.pdf", ["B1"]), "--bates", "ACME-", "--start", 99, "--out", self.d / "o")
        self.assertEqual([(r["first"], r["last"]) for r in out["files"]], [("ACME-000099", "ACME-000100"), ("ACME-000101", "ACME-000101")])
        self.assertEqual(out["next_number"], 102)
        for page in pymupdf.open(out["files"][0]["saved_as"]):       # bottom right as seen on screen, also when turned
            spot = page.search_for("ACME-")[0] * page.rotation_matrix
            self.assertGreater(spot.y0, page.rect.height - 40)
            self.assertGreater(spot.x0, page.rect.width - 100)
            self.assertGreater(spot.width, spot.height)
        self.run_it("number", a, "--bates", "A", "--start", 9, "--digits", 1, "--out", self.d / "p", code=2)
        self.assertFalse((self.d / "p").exists())

    def test_page_numbers_and_overlap(self):
        f = self.edit(self.pdf("a.pdf", ["A", "B"]), lambda d: d[1].insert_text((280, 820), "footer already here"))
        out = self.run_it("number", f, "--out", self.d / "o")["files"][0]
        self.assertEqual((out["first"], out["last"], out["overlaps_text_on_pages"]), ("Page 1 of 2", "Page 2 of 2", [2]))


if __name__ == "__main__":
    unittest.main()
