import io, json, pathlib, subprocess, sys, tempfile, unittest, zipfile
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor as C
from pptx.util import Inches, Pt as P
S = pathlib.Path(__file__).parent.parent / "plugins/office-accessibility-check/skills/office-accessibility-check/scripts"
sys.path.insert(0, str(S))
import fix, office, scan


def png():
    b = io.BytesIO(); Image.new("RGB", (40, 30), "navy").save(b, "PNG"); b.seek(0); return b
def tmp(name): return pathlib.Path(tempfile.mkdtemp()) / name
def save(d, name): p = tmp(name); d.save(p); return p
def word(title="T"): d = Document(); d.core_properties.title = title; return d
def deck(title="T"): d = Presentation(); d.core_properties.title = title; return d
def slide(d, title="One", layout=5):
    s = d.slides.add_slide(d.slide_layouts[layout])
    if title: s.shapes.title.text = title
    return s
def rules(d, name): return sorted(i["rule"] for i in scan.check(save(d, name)).items)
def link(p, words):
    h = OxmlElement("w:hyperlink"); h.set(qn("r:id"), p.part.relate_to("https://example.edu/a", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", is_external=True))
    h.append(p.add_run(words)._r); p._p.append(h)
def repack(p, change):
    out = tmp(p.name)
    with zipfile.ZipFile(p) as a, zipfile.ZipFile(out, "w") as b:
        for n in a.namelist(): b.writestr(n, change(n, a.read(n)))
    return out
def fixed(p, fixes):
    out = tmp("copy" + p.suffix); fix.apply(p, {"fingerprint": scan.check(p).pkg.sha, "fixes": fixes}, out); return out


class Word(unittest.TestCase):
    def test_clean_document(self):
        d = word(); d.add_heading("Plan", 1); d.add_paragraph("Some ordinary text here."); d.add_paragraph("Milk", style="List Bullet"); d.add_paragraph("Eggs", style="List Bullet")
        self.assertEqual(rules(d, "a.docx"), [])
    def test_picture(self):
        d = word(); d.add_picture(png()); d.add_picture(png()); d.add_picture(png()); d.add_picture(png())
        pr = d._body._body.xpath(".//wp:docPr"); pr[1].set("descr", "IMG_2041.jpg"); pr[2].set("descr", "Bar chart of rain by month"); pr[3].set("descr", "")
        self.assertEqual(rules(d, "a.docx"), ["alt", "alt", "altname"])
        p = save(d, "a.docx"); out = fixed(p, {"alt-1": 'A "navy" box & <frame>', "alt-2": {"decorative": True}, "altname-1": "Navy box"})
        self.assertEqual([i["rule"] for i in scan.check(out).items], [])
        self.assertEqual(Document(out)._body._body.xpath(".//wp:docPr")[0].get("descr"), 'A "navy" box & <frame>')
    def test_table(self):
        d = word(); t = d.add_table(2, 2)
        for i, c in enumerate(c for r in t.rows for c in r.cells): c.text = f"x{i}"
        d.add_table(1, 3); p = save(d, "a.docx")
        self.assertEqual([i["rule"] for i in scan.check(p).items], ["header"])
        self.assertEqual(scan.check(fixed(p, {"header-1": True})).items, [])
        t.cell(0, 0).merge(t.cell(0, 1)); self.assertEqual(rules(d, "a.docx"), ["header", "merged"])
    def test_headings(self):
        d = word()
        def bold(t): d.add_paragraph().add_run(t).bold = True
        bold("Course schedule"); d.add_paragraph("Classes meet twice a week."); bold("This whole sentence is bold for emphasis."); d.add_paragraph("More."); bold("Figure 2 Rain"); d.add_paragraph("End.")
        r = scan.check(p := save(d, "a.docx")); self.assertEqual([(i["rule"], i["what"]) for i in r.items], [("heading", "“Course schedule”")])
        out = fixed(p, {"heading-1": 2}); self.assertEqual(Document(out).paragraphs[0].style.name, "Heading 2")
        self.assertNotIn("heading", [i["rule"] for i in scan.check(out).items])
    def test_levels_links_lists(self):
        d = word(); d.add_heading("A", 1); d.add_heading("B", 3); link(d.add_paragraph("For rules, "), "click here"); link(d.add_paragraph("See "), "Library opening hours")
        for x in ("- a cat", "- a dog"): d.add_paragraph(x)
        p = save(d, "a.docx"); got = [i["rule"] for i in scan.check(p).items if i["rule"] != "contrast"]; self.assertEqual(got, ["levels", "link", "list"])
        out = fixed(p, {"levels-1": 2, "link-1": "Lab rules"}); self.assertIn("For rules, Lab rules", [x.text for x in Document(out).paragraphs])
    def test_contrast(self):
        d = word()
        def run(t, colour, size=11, bold=False): r = d.add_paragraph().add_run(t); r.font.color.rgb = RGBColor.from_string(colour); r.font.size = Pt(size); r.bold = bold
        run("Pale words.", "B0B0B0"); run("Pale again.", "B0B0B0"); run("Dark words.", "333333"); run("Large grey.", "888888", 18); run("Small grey.", "888888")
        p = save(d, "a.docx"); r = [i for i in scan.check(p).items]
        self.assertEqual([(i["rule"], i["colours"][0], i["ratio"]) for i in r], [("contrast", "B0B0B0", 2.16), ("contrast", "888888", 3.54)])
        self.assertEqual(scan.check(fixed(p, {"contrast-1": "#333333", "contrast-2": "000000"})).items, [])
        with self.assertRaisesRegex(office.Refused, "still too close"): fixed(p, {"contrast-1": "AAAAAA"})
    def test_unknown_background_is_skipped(self):
        d = word(); t = d.add_table(1, 1); t.style = "Medium Shading 1 Accent 1"; r = t.cell(0, 0).paragraphs[0].add_run("White on theme"); r.font.color.rgb = RGBColor(255, 255, 255)
        self.assertEqual(rules(d, "a.docx"), [])
    def test_title_language_and_length(self):
        d = word(""); [d.add_paragraph("word " * 40 + "end.") for _ in range(8)]
        for l in d.styles.element.xpath(".//w:lang"): l.getparent().remove(l)
        p = save(d, "a.docx"); self.assertEqual([i["rule"] for i in scan.check(p).items], ["language", "doctitle", "noheads"])
        self.assertEqual([i["rule"] for i in scan.check(fixed(p, {"language-1": "en-GB", "doctitle-1": "Essay"})).items], ["noheads"])
    def test_deleted_text_is_ignored(self):
        d = word(); p = d.add_paragraph("Kept."); r = p.add_run("click here"); de = OxmlElement("w:del"); p._p.append(de); de.append(r._r); self.assertEqual(rules(d, "a.docx"), [])


class Slides(unittest.TestCase):
    def test_clean_deck(self):
        d = deck(); s = slide(d, "Welcome", 1); s.placeholders[1].text = "First point"; slide(d, "Next"); self.assertEqual(rules(d, "a.pptx"), [])
    def test_missing_title(self):
        d = deck(); s = slide(d, None, 6); s.shapes.add_textbox(0, 0, Inches(3), Inches(1)).text_frame.text = "Hello"; slide(d, None, 5)
        p = save(d, "a.pptx"); self.assertEqual([i["rule"] for i in scan.check(p).items], ["title", "title"])
        out = fixed(p, {"title-1": "Greeting", "title-2": "Second"}); self.assertEqual(scan.check(out).items, [])
        q = Presentation(out); self.assertEqual([x.shapes.title.text for x in q.slides], ["Greeting", "Second"]); self.assertLess(q.slides[0].shapes.title.top + q.slides[0].shapes.title.height, 0)
    def test_pictures_shapes_and_groups(self):
        d = deck(); s = slide(d); s.shapes.add_picture(png(), 0, Inches(3)); s.shapes.add_shape(1, 0, 0, 9, 9); s.shapes.add_shape(1, 0, 0, 9, 9)
        g = s.shapes.add_group_shape(); g.shapes.add_picture(png(), 0, Inches(5))._element.nvPicPr.cNvPr.set("descr", ""); g._element.nvGrpSpPr.cNvPr.set("descr", "Two navy boxes")
        p = save(d, "a.pptx"); r = scan.check(p).items; self.assertEqual([i["rule"] for i in r], ["altname", "shape"]); self.assertIn("2 shapes", r[1]["what"])
        self.assertEqual(scan.check(fixed(p, {"altname-1": "Navy box", "shape-1": {"decorative": True}})).items, [])
        with self.assertRaisesRegex(office.Refused, "covers 2 shapes"): fixed(p, {"shape-1": "Boxes"})
        with self.assertRaisesRegex(office.Refused, "does not say"): fixed(p, {"altname-1": "image2.png"})
    def test_table_titles_links(self):
        d = deck(); s = slide(d, "Same"); t = s.shapes.add_table(2, 2, 0, Inches(2), Inches(5), Inches(1)).table; t.first_row = False; s = slide(d, "same ")
        r = s.shapes.add_textbox(0, Inches(3), Inches(3), Inches(1)).text_frame.paragraphs[0].add_run(); r.text = "Read more"; r.hyperlink.address = "https://example.edu"
        p = save(d, "a.pptx"); self.assertEqual([i["rule"] for i in scan.check(p).items], ["header", "link", "sametitle"])
        self.assertEqual([i["rule"] for i in scan.check(fixed(p, {"header-1": True, "link-1": "Course notes"})).items], ["sametitle"])
    def test_contrast_needs_a_known_background(self):
        def make(over):
            d = deck(); s = slide(d)
            if over: s.shapes.add_picture(png(), 0, Inches(3), Inches(5), Inches(2))._element.nvPicPr.cNvPr.set("descr", "Navy box")
            r = s.shapes.add_textbox(0, Inches(3), Inches(3), Inches(1)).text_frame.paragraphs[0].add_run(); r.text = "Pale"; r.font.size = P(20); r.font.color.rgb = C(200, 200, 200); return d
        self.assertEqual(rules(make(False), "a.pptx"), ["contrast"]); self.assertEqual(rules(make(True), "a.pptx"), [])
        p = save(make(False), "a.pptx"); self.assertEqual(scan.check(fixed(p, {"contrast-1": "222222"})).items, [])
    def test_reading_order(self):
        d = deck(); s = slide(d); a, b = (s.shapes.add_textbox(0, Inches(y), Inches(3), Inches(0.5)) for y in (5, 3)); a.text_frame.text, b.text_frame.text = "Below", "Above"
        self.assertEqual(rules(d, "a.pptx"), ["order"]); b.left = Inches(5); self.assertEqual(rules(d, "a.pptx"), [])


class Safety(unittest.TestCase):
    def setUp(self):
        d = word(""); d.add_paragraph("Hello."); self.p = save(d, "a.docx")
    def test_plan_is_checked(self):
        sha = scan.check(self.p).pkg.sha
        for plan, says in (({"fingerprint": "x", "fixes": {"doctitle-1": "A"}}, "different version"), ({"fingerprint": sha, "fixes": {}}, "no fixes"), ({"fingerprint": sha, "fixes": {"alt-9": "A"}}, "not in the scan"),
                           ({"fingerprint": sha, "fixes": {"doctitle-1": " "}}, "needs some text")):
            out = tmp("o.docx")
            with self.assertRaisesRegex(office.Refused, says): fix.apply(self.p, plan, out)
            self.assertFalse(out.exists())
        with self.assertRaisesRegex(office.Refused, "already exists"): fix.apply(self.p, {}, self.p)
    def test_other_parts_are_untouched(self):
        before = self.p.read_bytes(); out = fixed(self.p, {"doctitle-1": "New"}); self.assertEqual(before, self.p.read_bytes())
        with zipfile.ZipFile(self.p) as a, zipfile.ZipFile(out) as b:
            self.assertEqual(a.namelist(), b.namelist()); self.assertEqual([n for n in a.namelist() if a.read(n) != b.read(n)], ["docProps/core.xml"])
    def test_bad_files_are_refused(self):
        for data, says in ((b"junk", "could not be opened"), (b"\xd0\xcf\x11\xe0" + b"x" * 99, "password-protected")):
            p = tmp("a.docx"); p.write_bytes(data)
            with self.assertRaisesRegex(office.Refused, says): scan.check(p)
        for swap, says in ((lambda x: x.replace(b"<w:document", b"<!DOCTYPE a><w:document", 1), "unusual contents"), (lambda x: x.replace(b"<w:body>", b"<w:body>" + b"<w:sdt>" * 400).replace(b"</w:body>", b"</w:sdt>" * 400 + b"</w:body>"), "nested")):
            with self.assertRaisesRegex(office.Refused, says): scan.check(repack(self.p, lambda n, b: swap(b) if n == "word/document.xml" else b))
    def test_writer_keeps_awkward_text(self):
        from xml.dom import minidom
        raw = '<a xmlns="u" xmlns:b="v" b:c="1&#10;2 &quot;&lt;"><x xmlns="">t &amp;&#13; <!--n--></x></a>'
        self.assertEqual(office.xml(minidom.parseString(raw)).decode().split("\n", 1)[1], raw)
    def test_folder_run_and_report(self):
        d = pathlib.Path(tempfile.mkdtemp()); w = word("<b>"); w.add_picture(png()); w.add_paragraph("テスト <script>"); w.save(d / "a.docx"); deck().save(d / "b.pptx"); (d / "c.pdf").write_bytes(b"x"); (d / "~$a.docx").write_bytes(b"x"); (d / "bad.docx").write_bytes(b"x")
        p = subprocess.run([sys.executable, S / "scan.py", d, "--out", d / "r.html", "--pictures", d / "pics"], capture_output=True, env={"PYTHONIOENCODING": "cp1252"}); self.assertEqual(p.returncode, 0, p.stderr)
        j = json.loads(p.stdout.decode("utf-8")); self.assertEqual([pathlib.Path(f["file"]).name for f in j["files"]], ["a.docx", "b.pptx", "bad.docx"]); self.assertIn("not_checked", j["files"][2])
        self.assertEqual([pathlib.Path(x).name for x in j["skipped"]], ["c.pdf"]); self.assertTrue(pathlib.Path(j["files"][0]["results"][0]["picture"]).exists())
        h = (d / "r.html").read_text("utf-8"); self.assertNotIn("<script", h); self.assertIn("1 thing to fix", h); self.assertNotIn("http", h)


if __name__ == "__main__":
    unittest.main()
