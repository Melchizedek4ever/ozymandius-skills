"""Opens .docx and .pptx files, finds things in them, and writes a changed copy without disturbing the rest."""
import colorsys, hashlib, posixpath, re, zipfile, zlib
from urllib.parse import unquote
from xml.dom import minidom
from xml.parsers.expat import ExpatError

MAX = 400_000_000
OLD = b"\xd0\xcf\x11\xe0"


class Refused(Exception):
    pass


def ln(n):
    return n.localName or ""


def kids(n, *names):
    return [c for c in n.childNodes if c.nodeType == 1 and (not names or ln(c) in names)] if n else []


def kid(n, *path):
    for name in path:
        n = next(iter(kids(n, name)), None)
    return n


def walk(n, *names, stop=()):
    """Elements below n in reading order. Old-version duplicates (Fallback) are skipped."""
    stack = kids(n)[::-1] if n else []
    while stack:
        c = stack.pop()
        name = ln(c)
        if name == "Fallback" or name in stop:
            continue
        if not names or name in names:
            yield c
        stack.extend(kids(c)[::-1])


def first(n, *names):
    return next(walk(n, *names), None)


def up(n, *names):
    n = n.parentNode
    while n is not None and n.nodeType == 1:
        if ln(n) in names:
            return n
        n = n.parentNode
    return None


def attr(n, name, default=None):
    """An attribute by its short name, whatever prefix the file uses."""
    if n is not None:
        for a in n.attributes.values():
            if a.name.split(":")[-1] == name and not a.name.startswith("xmlns"):
                return a.value
    return default


def put(n, name, value):
    """Change an attribute if present, otherwise add it."""
    for a in list(n.attributes.values()):
        if a.name.split(":")[-1] == name.split(":")[-1] and not a.name.startswith("xmlns"):
            n.setAttribute(a.name, value)
            return
    n.setAttribute(name, value)


def on(n, name="val"):
    return n is not None and attr(n, name, "true").lower() not in ("0", "false", "off", "none")


def make(parent, name, before=None, /, **attrs):
    """New child with the parent's own prefix. `before` is the element to insert it ahead of."""
    pre = parent.tagName.rpartition(":")[0]
    el = parent.ownerDocument.createElementNS(parent.namespaceURI, f"{pre}:{name}" if pre else name)
    for k, v in attrs.items():
        el.setAttribute(k.replace("_", ":"), v)
    parent.insertBefore(el, before)
    return el


def text(n):
    return "".join(c.data for c in n.childNodes if c.nodeType in (3, 4))


def set_text(n, value):
    for c in list(n.childNodes):
        n.removeChild(c)
    n.appendChild(n.ownerDocument.createTextNode(value))
    if value != value.strip() and n.tagName.startswith("w:"):
        n.setAttribute("xml:space", "preserve")


def xml(doc):
    """Our own writer: Python's loses line breaks inside attributes on some versions."""
    esc = lambda s: s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\r", "&#13;")
    quo = lambda s: esc(s).replace('"', "&quot;").replace("\n", "&#10;").replace("\t", "&#9;")
    out, stack = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'], list(doc.childNodes)[::-1]
    while stack:
        n = stack.pop()
        if isinstance(n, str):
            out.append(n)
        elif n.nodeType == 1:
            out.append(f"<{n.tagName}" + "".join(f' {a.name}="{quo(a.value or '')}"' for a in n.attributes.values()))
            if n.childNodes:
                out.append(">")
                stack.append(f"</{n.tagName}>")
                stack.extend(list(n.childNodes)[::-1])
            else:
                out.append("/>")
        elif n.nodeType in (3, 4):
            out.append(esc(n.data))
        elif n.nodeType in (7, 8):
            out.append(n.toxml())
    return "".join(out).encode("utf-8")


class Package:
    def __init__(self, path):
        raw = path.read_bytes()
        self.path, self.sha, self.docs = path, hashlib.sha256(raw).hexdigest()[:16], {}
        if raw[:4] == OLD:
            raise Refused("It is password-protected or in the old .doc or .ppt format. Remove the password, or save it as .docx or .pptx.")
        try:
            self.zip = zipfile.ZipFile(path)
            infos = self.zip.infolist()
        except (zipfile.BadZipFile, OSError):
            raise Refused("It could not be opened. The file may be damaged.")
        self.names = {i.filename for i in infos}
        if sum(i.file_size for i in infos) > MAX or len(infos) != len(self.names):
            raise Refused("It is too large or oddly built, so it was not opened.")
        self.kind = "word" if "word/document.xml" in self.names else "slides" if "ppt/presentation.xml" in self.names else None
        if not self.kind:
            raise Refused("It is not a Word or PowerPoint file this can read.")

    def part(self, name):
        if name not in self.names:
            return None
        if name not in self.docs:
            try:
                raw = self.zip.read(name)
            except (zipfile.BadZipFile, OSError, EOFError, RuntimeError, NotImplementedError, zlib.error):
                raise Refused("Part of it is damaged or locked and could not be read.")
            if b"<!DOCTYPE" in raw or b"<\0!\0D\0" in raw:
                raise Refused("It has unusual contents that Office does not write, so it was not opened.")
            try:
                self.docs[name] = minidom.parseString(raw)
            except ExpatError:
                raise Refused("Part of it is damaged and could not be read.")
            layer, deep = [self.docs[name].documentElement], 0
            while layer:
                layer, deep = [c for n in layer for c in kids(n)], deep + 1
                if deep > 300:
                    raise Refused("Its contents are nested far deeper than Office allows, so it was not checked.")
        return self.docs[name].documentElement

    def rels(self, name):
        """{id: (type, target)} for a part. Targets inside the file are full paths."""
        folder, base = posixpath.split(name)
        out = {}
        for r in kids(self.part(f"{folder}/_rels/{base}.rels")):
            t = attr(r, "Target", "")
            if attr(r, "TargetMode") != "External":
                t = posixpath.normpath(t.lstrip("/") if t.startswith("/") else posixpath.join(folder, unquote(t)))
            out[attr(r, "Id")] = (attr(r, "Type", "").rsplit("/", 1)[-1], t)
        return out

    def related(self, name, kind):
        return next((t for k, t in self.rels(name).values() if k == kind and t in self.names), None)

    def save(self, out, changed):
        with zipfile.ZipFile(out, "x", zipfile.ZIP_DEFLATED) as z:
            for i in self.zip.infolist():
                z.writestr(i, xml(self.docs[i.filename]) if i.filename in changed else self.zip.read(i), i.compress_type)


# Colour

def contrast(a, b):
    def light(h):
        v = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
        r, g, b = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v]
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    x, y = sorted((light(a), light(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)


def is_hex(v):
    return bool(v and re.fullmatch(r"[0-9A-Fa-f]{6}", v))


def drawing_colour(holder, theme):
    """Hex colour from a solidFill or similar, or None when it cannot be worked out."""
    c = next(iter(kids(holder)), None)
    if c is None:
        return None
    v = attr(c, "val", "")
    v = v if ln(c) == "srgbClr" else attr(c, "lastClr") if ln(c) == "sysClr" else theme.get(v) if ln(c) == "schemeClr" else None
    if not is_hex(v):
        return None
    h, l, s = colorsys.rgb_to_hls(*(int(v[i:i + 2], 16) / 255 for i in (0, 2, 4)))
    for m in kids(c):
        try:
            amount = int(attr(m, "val", "")) / 100000
        except ValueError:
            return None
        if ln(m) == "lumMod":
            l *= amount
        elif ln(m) == "lumOff":
            l += amount
        else:
            return None  # see-through or otherwise blended
    return "".join(f"{round(x * 255):02X}" for x in colorsys.hls_to_rgb(h, min(max(l, 0), 1), s))
