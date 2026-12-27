"""Just enough Luau reading to find code without tripping over comments and text."""
import re

LONG = re.compile(r"\[(=*)\[")
SPECIAL = re.compile(r"--|\[=*\[|[\"'`{}]")
WORD = re.compile(r"[A-Za-z_]\w*|\S")
BEFORE_VALUE = set("=(,{[+-*/%^<>~.&|:") | {"return", "and", "or", "not", "in"}


def mask(src):
    """Blank out comments and strings, keeping every position. Returns (code, [(start, text)])."""
    out, texts, i, n = list(src), [], 0, len(src)
    braces = []  # one entry per open `{expression}` inside a backtick string: its nested { count

    def blank(a, b):
        for k in range(a, min(b, n)):
            if out[k] != "\n":
                out[k] = " "

    def backtick(start):
        """Read text up to the closing backtick or an opening brace."""
        k = start
        while k < n and src[k] not in "`{":
            k += 2 if src[k] == "\\" else 1
        k = min(k, n)
        texts.append((start, src[start:k]))
        blank(start, k + 1)
        if k < n and src[k] == "{":
            braces.append(0)
        return k + 1

    while m := SPECIAL.search(src, i):
        i = m.start()
        c = src[i]
        if src.startswith("--", i):
            m = LONG.match(src, i + 2)
            end = src.find("]" + m[1] + "]", m.end()) if m else src.find("\n", i)
            end = n if end < 0 else end + (len(m[1]) + 2 if m else 0)
            blank(i, end)
            i = end
        elif c == "[" and (m := LONG.match(src, i)):
            end = src.find("]" + m[1] + "]", m.end())
            end = n if end < 0 else end
            texts.append((m.end(), src[m.end():end]))
            blank(i, end + len(m[1]) + 2)
            i = end + len(m[1]) + 2
        elif c in "\"'":
            k = i + 1
            while k < n and src[k] != c and src[k] != "\n":
                k += 2 if src[k] == "\\" else 1
            texts.append((i + 1, src[i + 1:k]))
            blank(i + 1, k)
            i = k + 1
        elif c == "`":
            blank(i, i + 1)
            i = backtick(i + 1)
        elif c == "{" and braces:
            braces[-1] += 1
            i += 1
        elif c == "}" and braces:
            if braces[-1]:
                braces[-1] -= 1
                i += 1
            else:
                braces.pop()
                blank(i, i + 1)
                i = backtick(i + 1)
        else:
            i += 1
    return "".join(out), texts


def body_end(code, start):
    """Position where the function whose body begins at `start` ends."""
    depth, prev = 1, ""
    for m in WORD.finditer(code, start):
        w = m[0]
        if w in ("function", "do", "repeat") or (w == "if" and prev not in BEFORE_VALUE):
            depth += 1
        elif w in ("end", "until"):
            depth -= 1
            if not depth:
                return m.start()
        prev = w
    return len(code)


def params(code, open_paren):
    """Parameter names of the function whose '(' is at open_paren, and where its body starts."""
    depth, k = 0, open_paren
    while k < len(code):
        depth += {"(": 1, ")": -1}.get(code[k], 0)
        if not depth:
            break
        k += 1
    inside, parts, level, at = code[open_paren + 1:k], [], 0, 0
    for j, ch in enumerate(inside + ","):
        level += {"(": 1, "{": 1, "<": 1, ")": -1, "}": -1, ">": -1}.get(ch, 0)
        if ch == "," and level <= 0:
            parts.append(inside[at:j])
            at = j + 1
    names = [(m[0] if (m := re.match(r"\s*([A-Za-z_]\w*)", p)) else "").strip() for p in parts]
    return names, k + 1
