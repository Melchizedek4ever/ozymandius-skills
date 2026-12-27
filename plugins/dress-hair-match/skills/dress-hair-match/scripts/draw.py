"""Draws a simple front-view sketch of a neckline with a hairstyle, as SVG text."""
import math

BODY = "M132 160V198C130 212 72 214 52 240C44 260 40 320 38 380H262C260 320 256 260 248 240C228 214 170 212 168 198V160Z"
DRESS = {
    "strapless": "M0 292Q150 278 300 292V380H0Z",
    "sweetheart": "M0 284C60 278 80 252 112 258C138 262 146 278 150 288C154 278 162 262 188 258C220 252 240 278 300 284V380H0Z",
    "off-shoulder": "M0 246L56 250Q150 296 244 250L300 246V380H0Z",
    "one-shoulder": "M0 190H102L112 214Q170 282 300 292V380H0Z",
    "halter": "M128 196Q150 206 172 196L206 286L300 300V380H0V300L94 286Z",
    "high-neck": "M0 182Q150 190 300 182V380H0Z",
    "v-neck": "M0 190H114L150 288L186 190H300V380H0Z",
    "square": "M0 190H98V268H202V190H300V380H0Z",
    "boat": "M0 190H84L92 220Q150 236 208 220L216 190H300V380H0Z",
    "scoop": "M0 190H106C104 262 122 280 150 280C178 280 196 262 194 190H300V380H0Z",
    "collared": "M0 190H126L150 244L174 190H300V380H0Z",
}
BACK = {
    "down": [(110, 78), (150, 54), (190, 78), (204, 130), (210, 190), (212, 250), (196, 292), (172, 282), (150, 200), (128, 282), (104, 292), (88, 250), (90, 190), (96, 130)],
    "down-shoulder": [(110, 78), (150, 54), (190, 78), (206, 130), (212, 180), (204, 222), (176, 220), (150, 190), (124, 220), (96, 222), (88, 180), (94, 130)],
    "down-chin": [(110, 78), (150, 54), (190, 78), (204, 122), (206, 166), (188, 182), (150, 170), (112, 182), (94, 166), (96, 122)],
    "puff": [(112, 60), (106, 30), (128, 8), (150, 2), (172, 8), (194, 30), (188, 60), (150, 74)],
    "curly-top": [(104, 84), (102, 54), (122, 30), (150, 22), (178, 30), (198, 54), (196, 84), (150, 80)],
    "side": [(184, 78), (202, 100), (212, 150), (226, 200), (224, 262), (202, 300), (182, 280), (188, 220), (196, 160)],
    "short-full": [(102, 122), (100, 76), (122, 48), (150, 40), (178, 48), (200, 76), (198, 122), (150, 90)],
}


def _smooth(points):
    n, out = len(points), [f"M{points[0][0]} {points[0][1]}"]
    for i in range(n):
        a, b, c, d = (points[(i + k) % n] for k in (-1, 0, 1, 2))
        out.append("C%.1f %.1f %.1f %.1f %s %s" % (b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]))
    return "".join(out) + "Z"


def _mass(points, texture, hair):
    """One area of hair. Curls get a scalloped edge, braids get strand lines."""
    out = f'<path d="{_smooth(points)}" fill="{hair}"/>'
    radius = {"wavy": 0, "curly": 9, "coily": 7}.get(texture, 0)
    if radius:
        for i, (x, y) in enumerate(points):
            nx, ny = points[(i + 1) % len(points)]
            steps = max(1, round(math.hypot(nx - x, ny - y) / (radius * 1.3)))
            for s in range(steps):
                out += f'<circle cx="{x + (nx - x) * s / steps:.1f}" cy="{y + (ny - y) * s / steps:.1f}" r="{radius}" fill="{hair}"/>'
    return out


def _braid(points, hair, line, size=11):
    out = ""
    for i, (x, y) in enumerate(points):
        nx, ny = points[min(i + 1, len(points) - 1)]
        px, py = points[max(i - 1, 0)]
        angle = math.degrees(math.atan2(ny - py, nx - px)) + (35 if i % 2 else -35)
        out += f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{size}" ry="{size * .62:.1f}" transform="rotate({angle:.0f} {x:.1f} {y:.1f})" fill="{hair}" stroke="{line}"/>'
    return out


def sketch(neckline, shape, length, texture, dress="#1f7a5a", hair="#3a2418", skin="#b98262", title=""):
    """Returns one SVG drawing. Colours are 6-digit hex values, already checked by the caller."""
    line = "#ffffff55"
    down = BACK["down"] if length == "long" else BACK["down-chin"] if length == "chin" else BACK["down-shoulder"]
    behind = front = ""
    if shape in ("down", "half-up"):
        behind = _mass(down, texture, hair)
    elif shape == "tucked":
        behind = _mass(BACK["down-chin"], texture, hair)
    elif shape in ("low-bun", "low-bun-loose"):
        behind = _mass([(118, 172), (128, 152), (172, 152), (184, 172), (178, 196), (150, 204), (122, 196)], texture, hair)
    elif shape == "twist":
        behind = _mass([(140, 60), (168, 44), (190, 60), (202, 100), (196, 150), (176, 170), (150, 150)], "straight", hair)
    elif shape == "high-bun":
        behind = _mass([(124, 52), (124, 28), (150, 14), (176, 28), (176, 52), (150, 64)], texture, hair)
    elif shape == "ponytail":
        behind = _mass([(150, 44), (184, 36), (214, 66), (224, 130), (218, 200), (204, 236), (196, 180), (194, 110), (178, 66)], texture, hair)
    elif shape in ("puff", "curly-top", "short-full"):
        behind = _mass(BACK[shape], texture, hair)
    if shape == "side":
        side = BACK["side"] if length == "long" else [(x, y if y < 170 else 170 + (y - 170) * .5) for x, y in BACK["side"]]
        front = _mass(side, texture, hair)
    elif shape == "side-braid":
        behind = _mass([(170, 70), (198, 100), (202, 150), (194, 176), (172, 160)], texture, hair)
        front = _braid([(194 + 8 * math.sin(i / 3), 172 + i * 13) for i in range(10)], hair, line)
    if texture == "braids-locs" and shape in ("down", "half-up", "side", "ponytail"):
        lanes = {"side": range(182, 216, 8), "ponytail": range(200, 222, 7)}.get(shape, [*range(98, 126, 8), *range(178, 206, 8)])
        end = 280 if length == "long" else 212
        strands = "".join(f'<path d="M{x} 128V{end}" stroke="{line}" stroke-width="1.5" stroke-dasharray="5 3"/>' for x in lanes)
        if shape == "side":
            front += strands
        else:
            behind += strands
    top = {"puff": "M107 118C104 78 124 60 150 60C176 60 196 78 193 118C188 90 172 78 150 76C128 78 112 90 107 118Z"}.get(
        shape, "M105 128C98 78 122 54 150 54C178 54 202 78 195 128C190 100 178 92 158 84C140 96 114 98 105 128Z")
    cap = f'<path d="{top}" fill="{hair}"/>'
    if shape == "crown-braid":
        cap += _braid([(150 - 48 * math.cos(math.pi * i / 10), 100 - 44 * math.sin(math.pi * i / 10)) for i in range(11)], hair, line, 10)
    if shape == "half-up":
        cap += f'<path d="M107 112C120 84 136 74 150 72C164 74 180 84 193 112" fill="none" stroke="{line}" stroke-width="2.5"/>'
    if shape == "short-clip":
        cap += '<rect x="172" y="84" width="24" height="8" rx="4" transform="rotate(48 184 88)" fill="#e9c45c" stroke="#8a6a1c"/>'
    if shape == "low-bun-loose":
        cap += f'<path d="M108 118C102 146 108 160 104 176M192 118C198 146 192 160 196 176" fill="none" stroke="{hair}" stroke-width="4" stroke-linecap="round"/>'
    ears = "" if shape == "down" else f'<ellipse cx="107" cy="130" rx="6" ry="11" fill="{skin}"/><ellipse cx="193" cy="130" rx="6" ry="11" fill="{skin}"/>'
    collar = '<path d="M126 192L150 244L112 236ZM174 192L150 244L188 236Z" fill="#ffffffcc" stroke="#00000033"/>' if neckline == "collared" else ""
    uid = "c" + "".join(ch for ch in f"{neckline}{shape}{length}{texture}" if ch.isalnum())
    return (f'<svg viewBox="20 -6 260 386" role="img" aria-label="{title}"><clipPath id="{uid}"><path d="{BODY}"/></clipPath>{behind}'
            f'<path d="{BODY}" fill="{skin}"/><path d="M132 176Q150 194 168 176V166H132Z" fill="#00000022"/>'
            f'<g clip-path="url(#{uid})"><path d="{DRESS[neckline]}" fill="{dress}"/><path d="M92 380C96 340 92 320 88 300M208 380C204 340 208 320 212 300" stroke="#00000030" fill="none" stroke-width="2"/></g>{collar}'
            f'{ears}<ellipse cx="150" cy="124" rx="43" ry="55" fill="{skin}"/>'
            f'<path d="M127 124Q134 129 141 124M159 124Q166 129 173 124M141 154Q150 161 159 154" stroke="#00000066" stroke-width="2" fill="none" stroke-linecap="round"/>{cap}{front}</svg>')
