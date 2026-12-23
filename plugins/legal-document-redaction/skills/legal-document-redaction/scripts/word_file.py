# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Read and clean .docx files at the XML level, so text in every part of the file is covered."""
import io
import posixpath
import re
import zipfile
from urllib.parse import unquote

from lxml import etree

from common import Block, Refused

WNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
CT = "{http://schemas.openxmlformats.org/package/2006/content-types}"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
ATTRS = {"descr", "title", "tooltip", "alt", "string", "displayText", "name", "author", "initials"}
VAL_PARENTS = {"alias", "tag", "docVar", "default", "statusText", "helpText", "result", "lid"}
CHANGES = {"ins", "del", "moveFrom", "moveTo", "cellIns", "cellDel", "cellMerge", "rPrChange", "pPrChange",
           "sectPrChange", "tblPrChange", "tblPrExChange", "tcPrChange", "trPrChange", "tblGridChange", "numberingChange"}
KNOWN = re.compile(r"(\[Content_Types\]\.xml|_rels/.*|docProps/.*|customXml/.*|word/(_rels/.*|theme/.*|media/.*|fonts/.*|"
                   r"(charts|diagrams|glossary)/.*\.(xml|rels)|[^/]+\.xml))$")
MAX_BYTES = 300_000_000


def ln(el):
    return etree.QName(el).localname if isinstance(el.tag, str) else ""


def w(name):
    return f"{{{WNS}}}{name}"


def val(el, name="val"):
    return el.get(w(name)) if el is not None else None


def on(el):
    return el is not None and (val(el) or "true").lower() not in ("0", "false", "off")


def drop(el):
    parent = el.getparent()
    if parent is not None:
        if el.tail:
            prev = el.getprevious()
            if prev is not None:
                prev.tail = (prev.tail or "") + el.tail
            else:
                parent.text = (parent.text or "") + el.tail
        parent.remove(el)


def unwrap(el):
    parent, at = el.getparent(), el.getparent().index(el)
    for i, child in enumerate(list(el)):
        parent.insert(at + i, child)
    parent.remove(el)


class WordFile:
    kind = "Word"

    def __init__(self, data):
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
            infos = z.infolist()
            if sum(i.file_size for i in infos) > MAX_BYTES:
                raise Refused("the file unpacks to more than 300 MB")
            self.parts = {i.filename: z.read(i) for i in infos if not i.is_dir()}
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError):
            raise Refused("not a readable .docx file (it may be damaged or password-protected)") from None
        if "word/document.xml" not in self.parts:
            raise Refused("not a standard Word document")
        parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, remove_comments=True)
        self.trees = {}
        for name, raw in self.parts.items():
            if name.endswith((".xml", ".rels")):
                try:
                    self.trees[name] = etree.fromstring(raw, parser)
                except etree.XMLSyntaxError:
                    raise Refused("part of the file is damaged and cannot be read") from None
        self.hidden_styles = {val(s, "styleId") for s in self._all("word/styles.xml", "style")
                              if on(s.find(f"{w('rPr')}/{w('vanish')}"))}

    # ---- helpers
    def _all(self, part, name):
        tree = self.trees.get(part)
        return [] if tree is None else [e for e in tree.iter() if ln(e) == name]

    def _content(self):
        return [n for n in self.trees if n.startswith("word/") and not n.endswith(".rels") and "/theme/" not in n]

    @staticmethod
    def _label(part):
        stem = posixpath.basename(part)[:-4]
        return "" if stem == "document" else re.sub(r"\d+$", "", stem) + ", "

    def _hidden(self, run):
        props = run.find(w("rPr"))
        if props is None:
            style = None
        else:
            flag = props.find(w("vanish"))
            if flag is not None:
                return on(flag)
            style = val(props.find(w("rStyle")))
        para = next((a for a in run.iterancestors() if ln(a) == "p"), None)
        p_style = val(para.find(f"{w('pPr')}/{w('pStyle')}")) if para is not None else None
        return bool({style, p_style} & self.hidden_styles - {None})

    @staticmethod
    def _blacked(run):
        """Dark text on black highlighting or shading: a visual cover, not a redaction."""
        props = run.find(w("rPr"))
        if props is None:
            return False
        shade = props.find(w("shd"))
        black = val(props.find(w("highlight"))) == "black" or (
            shade is not None and re.fullmatch(r"[0-2][0-9A-F]([0-2][0-9A-F]){2}", (val(shade, "fill") or "").upper()))
        color = (val(props.find(w("color"))) or "auto").upper()
        return bool(black) and (color == "AUTO" or bool(re.fullmatch(r"[0-3][0-9A-F]([0-3][0-9A-F]){2}", color)))

    @staticmethod
    def _faint(run):
        props = run.find(w("rPr"))
        if props is None:
            return False
        size = val(props.find(w("sz"))) or ""
        return ((val(props.find(w("color"))) or "").upper() == "FFFFFF" and props.find(w("shd")) is None
                and props.find(w("highlight")) is None) or (size.isdigit() and int(size) <= 4)

    @staticmethod
    def _has_text(run):
        return any(ln(t) in ("t", "delText") and (t.text or "").strip() for t in run.iter())

    def _runs(self, test):
        return [r for part in self._content() for r in self._all(part, "r")
                if r.tag == w("r") and test(r) and self._has_text(r)]

    # ---- reading
    def blocks(self):
        for part in self._content():
            tree, label = self.trees[part], self._label(part)
            streams = {}
            count, numbers = 0, {}
            for el in tree.iter():
                name = ln(el)
                if name == "p":
                    count += 1
                    numbers[el] = count
                    continue
                piece = None
                if name in ("t", "delText", "instrText", "delInstrText"):
                    piece = el.text or ""
                elif name == "noBreakHyphen":
                    piece = "-"
                elif name in ("tab", "ptab", "br", "cr") and el.getparent() is not None and ln(el.getparent()) == "r":
                    piece = "\t" if "tab" in name else "\n"
                elif name in ("v", "f") and "/charts/" in part and el.text:
                    streams.setdefault((el, "value"), []).append((el, el.text))
                    continue
                if piece is None:
                    continue
                para = next((a for a in el.iterancestors() if ln(a) == "p"), tree)
                kinds = {"t": "text", "delText": "deleted", "instrText": "code", "delInstrText": "code"}
                for kind in ([kinds[name]] if name in kinds else ["text", "deleted"]):
                    streams.setdefault((para, kind), []).append((el, piece))
            for (para, kind), tokens in streams.items():
                if kind == "deleted" and not any(ln(e) == "delText" for e, _ in tokens):
                    continue
                where = f"{label}paragraph {numbers[para]}" if para in numbers else f"{label}embedded text"
                if kind == "deleted":
                    where += " (deleted text)"
                yield Block("".join(p for _, p in tokens), where or "document", self._writer(tokens))
        for el, key, where in self._attributes():
            yield Block(el.get(key), where, self._attr_writer(el, key))
        for part, tree in self.trees.items():
            if part.endswith(".rels"):
                for r in tree.iter(REL):
                    if r.get("TargetMode") == "External":
                        yield Block(unquote(r.get("Target") or ""), "link address", self._link_writer(r))
            elif part.startswith(("docProps/", "customXml/")):
                for el in tree.iter():
                    if (el.text or "").strip():
                        yield Block(el.text, "file properties", lambda spans: None)

    def _attributes(self):
        for part in self._content():
            for el in self.trees[part].iter():
                if not isinstance(el.tag, str):
                    continue
                parent = ln(el)
                for key, value in el.attrib.items():
                    short = etree.QName(key).localname
                    if len(value) > 3 and (short in ATTRS or (short in ("val", "value") and parent in VAL_PARENTS | {"listItem"})):
                        yield el, key, f"{self._label(part)}label or description"

    @staticmethod
    def _writer(tokens):
        def write(spans):
            starts, at = [], 0
            for _, piece in tokens:
                starts.append(at)
                at += len(piece)
            for s in sorted(spans, key=lambda x: -x.start):
                touched = [i for i, (_, p) in enumerate(tokens) if starts[i] < s.end and s.start < starts[i] + len(p)]
                target = next((i for i in touched if ln(tokens[i][0]) not in ("noBreakHyphen", "tab", "ptab", "br", "cr")), None)
                for i in reversed(touched):
                    el = tokens[i][0]
                    if ln(el) in ("noBreakHyphen", "tab", "ptab", "br", "cr"):
                        if el.getparent() is not None:
                            drop(el)
                        continue
                    text, a, b = el.text or "", max(0, s.start - starts[i]), s.end - starts[i]
                    el.text = text[:a] + (s.replacement if i == target else "") + text[b:]
                    if ln(el) in ("t", "delText", "instrText"):
                        el.set(XML_SPACE, "preserve")
        return write

    @staticmethod
    def _attr_writer(el, key):
        def write(spans):
            text = el.get(key)
            for s in sorted(spans, key=lambda x: -x.start):
                text = text[:s.start] + s.replacement + text[s.end:]
            el.set(key, text)
        return write

    @staticmethod
    def _link_writer(rel):
        def write(spans):
            if spans:
                rel.set("Target", "https://redacted.invalid/")
        return write

    # ---- hidden data
    def hidden(self):
        tags = {}
        for part in self._content():
            for el in self.trees[part].iter():
                if isinstance(el.tag, str) and el.tag.startswith(f"{{{WNS}}}"):
                    tags[ln(el)] = tags.get(ln(el), 0) + 1
        out = {}
        changes = sum(tags.get(c, 0) for c in CHANGES)
        comments = sum(len(self._all(p, "comment")) for p in self._content() if "/comments" in p)
        out["tracked changes"] = changes
        out["comments"] = comments
        out["hidden text"] = len(self._runs(self._hidden))
        out["white or tiny text (not removed, check it)"] = len(self._runs(self._faint))
        out["file properties (author, company, dates)"] = sum(
            1 for p, t in self.trees.items() if p.startswith("docProps/")
            for e in t.iter() if ln(e) in ("creator", "lastModifiedBy", "Company", "Manager", "title", "subject", "keywords",
                                           "description", "category", "lpwstr") and (e.text or "").strip())
        out["custom data parts"] = sum(1 for p in self.parts if re.fullmatch(r"customXml/item\d+\.xml", p))
        out["links to private file paths"] = sum(
            1 for p, t in self.trees.items() if p.endswith(".rels") for r in t.iter(REL)
            if r.get("TargetMode") == "External" and re.match(r"file:|[A-Za-z]:|\\\\", r.get("Target") or ""))
        return {k: v for k, v in out.items() if v}

    def failed(self):
        n = len(self._runs(self._blacked))
        return [{"where": "Word text", "problem": "text is still there under black highlighting", "pieces": n}] if n else []

    def notes(self):
        images = sum(1 for p in self.parts if p.startswith("word/media/"))
        out = [f"{images} image(s) inside were not read. Look at each one."] if images else []
        if any(p.startswith("_xmlsignatures/") for p in self.parts):
            out.append("The file is digitally signed. A redacted copy will not keep the signature.")
        return out

    def blocker(self):
        odd = [p for p in self.parts if not KNOWN.match(p) and not p.startswith("_xmlsignatures/")]
        if odd:
            return "it holds an embedded file or macro that cannot be checked. Remove it in Word, then try again"
        if any(ln(e) == "altChunk" for p in self._content() for e in self.trees[p].iter()):
            return "it holds an imported document that cannot be checked. Save it again in Word, then try again"
        return None

    # ---- cleaning
    def clean(self, accept_changes):
        if self.hidden().get("tracked changes"):
            if not accept_changes:
                raise Refused("it has tracked changes. Accept or reject them in Word, or rerun with --accept-changes")
            self._accept()
        done = []
        blacked = self._runs(self._blacked)
        previous = None
        for run in blacked:
            joined = previous is not None and run.getprevious() is previous
            first = True
            for t in [t for t in run.iter() if ln(t) == "t"]:
                t.text = "[REDACTED]" if first and not joined else ""
                first = False
            props = run.find(w("rPr"))
            for tag in ("highlight", "shd"):
                el = props.find(w(tag))
                if el is not None:
                    props.remove(el)
            previous = run
        if blacked:
            done.append(f"removed text under black highlighting ({len(blacked)} pieces)")
        hidden = self._runs(self._hidden)
        for run in hidden:
            drop(run)
        if hidden:
            done.append(f"removed hidden text ({len(hidden)} pieces)")
        n = self.hidden().get("comments")
        if n:
            done.append(f"removed comments ({n})")
        for part in self._content():
            for el in list(self.trees[part].iter()):
                name = ln(el)
                if name in ("commentRangeStart", "commentRangeEnd", "commentReference", "dataBinding", "rsids", "attachedTemplate",
                            "mailMerge", "docVars", "trackRevisions", "proofErr"):
                    drop(el)
                    continue
                for key in [k for k in el.attrib if etree.QName(k).localname.startswith("rsid")]:
                    del el.attrib[key]
        self._remove(lambda p: re.match(r"word/(comments[^/]*|people)\.xml$|docProps/|customXml/|_xmlsignatures/", p))
        self._remove(lambda p: p == "word/_rels/settings.xml.rels")
        done.append("removed file properties, custom data and editing history")
        for tree in [t for p, t in self.trees.items() if p.endswith(".rels")]:
            for r in tree.iter(REL):
                if r.get("TargetMode") == "External" and re.match(r"file:|[A-Za-z]:|\\\\", r.get("Target") or ""):
                    r.set("Target", "https://redacted.invalid/")
        return done

    def _remove(self, test):
        gone = {p for p in self.parts if test(p)}
        gone |= {p for p in self.parts if p.endswith(".rels") and self._source(p) in gone}
        for p in gone:
            self.parts.pop(p, None)
            self.trees.pop(p, None)
        for name, tree in self.trees.items():
            if name.endswith(".rels"):
                base = posixpath.dirname(self._source(name))
                for r in list(tree.iter(REL)):
                    if r.get("TargetMode") != "External":
                        t = r.get("Target") or ""
                        full = t.lstrip("/") if t.startswith("/") else posixpath.normpath(posixpath.join(base, t))
                        if full in gone:
                            tree.remove(r)
        types = self.trees["[Content_Types].xml"]
        for o in list(types.iter(CT + "Override")):
            if (o.get("PartName") or "").lstrip("/") in gone:
                types.remove(o)

    @staticmethod
    def _source(rels):
        folder, name = posixpath.split(rels)
        return posixpath.join(posixpath.dirname(folder), name[:-5])

    def _accept(self):
        for part in self._content():
            tree = self.trees[part]
            if any(ln(e) in ("cellIns", "cellDel", "cellMerge") for e in tree.iter()):
                raise Refused("it has tracked changes to table cells. Accept or reject them in Word first")
            for row in [r for r in tree.iter(w("tr")) if r.find(f"{w('trPr')}/{w('del')}") is not None]:
                drop(row)
            merge = [p for p in tree.iter(w("p")) if any(
                p.find(f"{w('pPr')}/{w('rPr')}/{w(t)}") is not None for t in ("del", "moveFrom"))]
            for el in list(tree.iter()):
                if not isinstance(el.tag, str) or not el.tag.startswith(f"{{{WNS}}}") or el.getparent() is None:
                    continue
                name = ln(el)
                if name in ("del", "moveFrom") or name.endswith("Change") and name in CHANGES:
                    drop(el)
                elif name.startswith(("moveFromRange", "moveToRange", "customXmlInsRange", "customXmlDelRange", "customXmlMove")):
                    drop(el)
            for el in [e for e in tree.iter(w("ins"), w("moveTo"))]:
                unwrap(el)
            for p in reversed(merge):
                following = p.getnext()
                rest = [c for c in p if ln(c) != "pPr"]
                if not rest:
                    if following is not None or p.getprevious() is not None:
                        drop(p)
                elif following is not None and following.tag == w("p"):
                    for c in [c for c in following if ln(c) != "pPr"]:
                        p.append(c)
                    drop(following)

    def save(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for name in sorted(self.parts, key=lambda p: (p != "[Content_Types].xml", p)):
                tree = self.trees.get(name)
                raw = self.parts[name] if tree is None else etree.tostring(tree, xml_declaration=True, encoding="UTF-8", standalone=True)
                z.writestr(zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)), raw, zipfile.ZIP_DEFLATED)
        return buf.getvalue()

    def everything(self):
        """All text in the file by a second route, for the final check."""
        for tree in self.trees.values():
            yield "".join(tree.itertext())
            for el in tree.iter():
                if isinstance(el.tag, str):
                    yield from (v for v in el.attrib.values() if len(v) > 3)
