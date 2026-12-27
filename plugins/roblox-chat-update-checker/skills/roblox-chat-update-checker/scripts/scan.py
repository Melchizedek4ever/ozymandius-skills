#!/usr/bin/env python3
"""Find the code in a Roblox game that platform-integrated chat will break. Reads only; never runs game code or goes online."""
import argparse, bisect, json, pathlib, re, sys
import xml.etree.ElementTree as ET
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import luau, page

CODE = (".lua", ".luau")
XML = (".rbxlx", ".rbxmx")
SCRIPTS = ("Script", "LocalScript", "ModuleScript")
SKIP = {".git", "node_modules", "dist", "build"}
ADDON = re.compile(r"(?i)^(adonis\w*|cmdr|hd ?admin\w*|kohl'?s admin.*|_index|packages|serverpackages|devpackages|roblox_packages)$")
HANDLER = re.compile(r"\b(MessageReceived|SendingMessage|OnBubbleAdded|OnChatWindowAdded|OnIncomingMessage|ShouldDeliverCallback)\s*"
                     r"(?::\s*(?:[Cc]onnect|Once|ConnectParallel)\s*\(|=(?!=))\s*(function\b|nil\b|[A-Za-z_][\w.:]*)?")
LISTEN = r"\s*:\s*(?:[Cc]onnect|Once|[Ww]ait|ConnectParallel)\b"
COMMAND = re.compile(r"[/:;!][A-Za-z]\w{1,24}(?=\s|$)")

# key: (level, title, what happens, what to do)
RULES = {
    "text": ("breaks", "Reads what players type", "Message text comes back empty, so this code runs but sees nothing.",
             "For your own chat window, use a TextChannelWindow with its Target set to the channel. For commands, use a TextChatCommand. Logging or exporting messages has no replacement."),
    "chatted": ("breaks", "Listens for chat with Chatted", "The message arrives empty, so commands typed in chat stop working.",
                "Make a TextChatCommand for each command and move the code into its Triggered event. Keep your permission check."),
    "incoming": ("breaks", "Changes messages with OnIncomingMessage", "Roblox stops running this code, so tags, colours and edits made here disappear.",
                 "For tags, wait for role badges, which Roblox plans for February 2027. For commands, use a TextChatCommand."),
    "prefix": ("breaks", "Uses chat tags (PrefixText)", "Tags in front of names stop working, and there is no replacement yet.",
               "Roblox plans role badges for February 2027. Until then, its advice is to leave the new chat off if your game needs tags."),
    "send": ("breaks", "Sends chat from a script (SendAsync)", "Preset messages, chat wheels and custom chat boxes that use this are no longer supported.",
             "Move preset phrases to Quick Words in Creator Hub. For a custom chat box, use a TextChannelWindow."),
    "old": ("old", "Uses the old chat system", "This belongs to the chat system that came before TextChatService.",
            "Set TextChatService.ChatVersion to TextChatService, then follow Roblox’s guide to moving off legacy chat."),
    "passed": ("check", "Hands a message to other code", "The code that receives the message may read its text. This scan does not follow it.",
               "Open the function it goes to and look for .Text, .Translation or .PrefixText."),
    "maybe": ("check", "Mentions Chatted without listening to it here", "It may be the player chat event, or something in the game with the same name.",
              "If it is the player’s Chatted event, move those commands to TextChatCommand."),
    "surface": ("check", "Shows text that players write", "Not part of the May change. Roblox’s existing rules apply now to signs, pet names, boards and similar text.",
                "Check that each player can submit at most once a minute, that the text is filtered, and that players cannot reply to each other. If it is really a chat, it must use TextChatService."),
    "sent": ("check", "Sends typed text to the server", "It may be a sign, a pet name, a search box or a home-made chat. Only the first two and similar shared text need limits.",
             "If other players can see the text, limit it to once a minute per player and filter it. If it is a chat, move it to TextChatService."),
    "hidden": ("check", "Loads code from outside the game file", "This scan cannot see that code, and admin add-ons often read chat.",
               "Find out what it is, update it, and check whether its maker supports platform-integrated chat."),
}


def scan_source(name, src, off=False):
    src = src.replace("\r\n", "\n").replace("\r", "\n")
    code, texts = luau.mask(src)
    starts = [0] + [m.end() for m in re.finditer("\n", src)]
    lines, found, reads_chat = src.split("\n"), {}, False

    def add(rule, pos, sure=True):
        line = bisect.bisect_right(starts, pos)
        found.setdefault((rule, line), {"rule": rule, "script": name, "line": line, "code": lines[line - 1].strip()[:160], "off": off,
                                        "addon": any(ADDON.match(p) for p in re.split(r"[/\\]", name))})

    def message_in(var, a, b):
        """Report reads of a chat message held in `var` between two positions."""
        nonlocal reads_chat
        if not var or var == "_":
            return
        for m in re.finditer(rf"(?<![\w.:]){re.escape(var)}\s*\.\s*(Text|Translation)\b(?!\s*=(?!=))", code[a:b]):
            reads_chat = True
            add("text", a + m.start())
        for m in re.finditer(rf"[(,]\s*{re.escape(var)}\s*(?=[,)])", code[a:b]):
            add("passed", a + m.end() - 1)

    def function(at):
        """`at` is just after the word function (and any name): read its message parameter."""
        k = code.find("(", at)
        if k >= 0:
            names, body = luau.params(code, k)
            message_in(names[0] if names else "", body, luau.body_end(code, body))

    for m in HANDLER.finditer(code):
        event, target = m[1], m[2]
        if target == "nil":
            continue
        if event == "OnIncomingMessage":
            add("incoming", m.start())
        if target == "function":
            function(m.end())
        elif target:
            short = re.escape(re.split(r"[.:]", target)[-1])
            d = re.search(rf"\bfunction\s+(?:[\w.]+[.:])?{short}\s*(?=[(<])|\b{short}\s*=\s*function\b", code)
            if d:
                function(d.end())
            elif event != "OnIncomingMessage":
                add("passed", m.start())
    for m in re.finditer(r"\bfunction\b[^()\n]*\(", code):  # parameters declared as TextChatMessage
        k = m.end() - 1
        names, body = luau.params(code, k)
        typed = {t[1] for t in re.finditer(r"(\w+)\s*:\s*TextChatMessage\b", code[k:body])}
        for v in typed & set(names):
            message_in(v, body, luau.body_end(code, body))
    for m in re.finditer(r"\blocal\s+(\w+)\s*(?::\s*TextChatMessage\??\s*)?=[^\n]{0,200}?(?:MessageReceived\s*:\s*Wait|[:.]\s*SendAsync)\s*\(", code):
        message_in(m[1], m.end(), len(code))

    for m in re.finditer(r"\bChatted\b(?!\s*=(?!=))", code):
        before, after = code[max(0, m.start() - 60):m.start()].rstrip(), code[m.end():m.end() + 60]
        if not before.endswith("."):
            continue
        if re.search(r"\bChat(?:Service)?\s*\.$", before):
            add("old", m.end() - 1)
        elif re.match(LISTEN, after):
            reads_chat = True
            add("chatted", m.end() - 1)
        else:
            add("maybe", m.end() - 1)
    for m in re.finditer(r"\.\s*PrefixText\b", code):
        add("prefix", m.start())
    for m in re.finditer(r"[.:]\s*SendAsync\b(?!\s*=(?!=))", code):
        if not re.search(r"\bfunction\s+[\w.]*$", code[max(0, m.start() - 80):m.start()]):
            add("send", m.start())

    for m in re.finditer(r"\bChat\s*:\s*(?:Chat|InvokeChatCallback|RegisterChatCallback|FilterString\w+)\s*\(|\bPlayers\s*:\s*Chat\s*\(|\.\s*PlayerChatted" + LISTEN, code):
        add("old", m.start())
    for pos, text in texts:
        if text in ("ChatMakeSystemMessage", "ChatServiceRunner", "ChatWindowSize", "ChatWindowPosition", "ChatBarDisabled"):
            add("old", pos)
        elif re.fullmatch(r"rbxassetid://\d+", text) and re.search(r"\brequire\s*\(\s*[\"']$", src[:pos][-40:]):
            add("hidden", pos)
    for m in re.finditer(r"\brequire\s*\(\s*\d+", code):
        add("hidden", m.start())

    # One "look at this" per script is enough for text written outside chat.
    m = re.search(r"\b(?:GetNonChatStringFor\w+|GetChatForUserAsync|FilterStringAsync)\b", code)
    if m and not any(r == "old" and l == bisect.bisect_right(starts, m.start()) for r, l in found):
        add("surface", m.start())
    m = re.search(r"\.\s*FocusLost" + LISTEN, code)
    if m and re.search(r":\s*(?:FireServer|InvokeServer)\s*\(", code):
        add("sent", m.start())
    commands = sorted({c[0] for _, t in texts if (c := COMMAND.match(t))}) if reads_chat else []
    return list(found.values()), commands


def is_roblox(path):
    with path.open("rb") as f:
        return f.read(7) == b"<roblox"


def from_xml(path):
    """Scripts and chat settings from a Roblox XML place or model."""
    raw = path.read_bytes()
    if raw[:8] == b"<roblox!":
        raise ValueError(f"{path.name} is a binary file. In Studio choose File > Save to File As, pick the .rbxlx type, and scan that copy.")
    text = re.sub(r"&#(?:x(?:[0-8bcef]|1[0-9a-f])|[0-8]|1[124-9]|2\d|3[01]);|[\x00-\x08\x0b\x0c\x0e-\x1f]", "", raw.decode("utf-8", "replace"), flags=re.I)
    if "<!" in text.split("<roblox", 1)[0]:
        raise ValueError(f"{path.name} has unusual XML that Roblox does not write, so it was not opened.")
    try:
        root = ET.fromstring(text)
    except ET.ParseError as err:
        raise ValueError(f"{path.name} could not be read as a Roblox XML file ({err}).")
    scripts, settings = [], {}
    stack = [(i, ()) for i in reversed(root.findall("Item"))]
    while stack:
        item, parents = stack.pop()
        kind = item.get("class", "")
        props = {p.get("name"): (p.text or "") for p in item.iterfind("Properties/*")}
        where = parents + (props.get("Name") or kind,)
        if kind == "TextChatService":
            settings.update({k: props[k].strip() for k in ("ChatVersion", "PlatformIntegratedChat") if k in props})
        if kind in SCRIPTS:
            scripts.append(("/".join(where), props.get("Source", ""), props.get("Disabled", "").strip() == "true"))
        stack.extend((i, where) for i in reversed(item.findall("Item")))
    return scripts, settings


def collect(paths):
    scripts, settings, notes, binary = [], {}, [], []
    for given in map(pathlib.Path, paths):
        if not given.exists():
            raise ValueError(f"{given} was not found.")
        inside = sorted(p for p in given.rglob("*") if p.is_file() and not p.is_symlink() and not SKIP & set(p.relative_to(given).parts)) if given.is_dir() else [given]
        for p in inside:
            name, end = p.relative_to(given).as_posix() if given.is_dir() else p.name, p.suffix.lower()
            if end in CODE:
                scripts.append((name, p.read_text("utf-8", "replace"), False))
            elif end in XML or (not given.is_dir() and is_roblox(p)):
                try:
                    got, extra = from_xml(p)
                except ValueError as err:
                    if not given.is_dir():
                        raise
                    notes.append(str(err))
                    continue
                scripts += [(f"{name}/{n}" if given.is_dir() else n, s, o) for n, s, o in got]
                settings.update(extra)
            elif end in (".rbxl", ".rbxm"):
                binary.append(name)
            elif name.endswith(".project.json"):
                text = p.read_text("utf-8", "replace")
                for k in ("ChatVersion", "PlatformIntegratedChat"):
                    if m := re.search(rf'"{k}"\s*:\s*(?:\{{\s*"Enum"\s*:\s*)?"?(\w+)', text):
                        settings[k] = m[1]
    if binary:
        notes.append(f"Not scanned, because they are binary files: {', '.join(binary[:3])}{f' and {len(binary) - 3} more' if len(binary) > 3 else ''}. In Studio, choose File > Save to File As for a place (.rbxlx) or Save to File for a model (.rbxmx), then scan that copy.")
    if not scripts:
        raise ValueError(" ".join(notes) or "No scripts were found. Give a .rbxlx or .rbxmx file, a .lua or .luau file, or a folder of them.")
    return scripts, settings, notes


def run(paths):
    scripts, settings, notes = collect(paths)
    found, commands = [], set()
    for name, src, off in scripts:
        f, c = scan_source(name, src, off)
        found += f
        commands |= set(c)
    order = list(RULES)
    found.sort(key=lambda f: (order.index(f["rule"]), f["addon"], f["script"], f["line"]))
    old = settings.get("ChatVersion") in ("0", "LegacyChatService")
    on = settings.get("PlatformIntegratedChat") in ("2", "Enabled")
    count = {level: sum(RULES[f["rule"]][0] == level for f in found) for level in ("breaks", "old", "check")}
    if old:
        notes.insert(0, "TextChatService.ChatVersion is set to the old chat system. Move that first, because the new chat needs TextChatService.")
    if on:
        notes.insert(0, "Platform-integrated chat is already switched on in this file, so anything listed as breaking is broken now.")
    if any(f["addon"] for f in found):
        notes.append("Some results are inside add-ons. Update the add-on instead of editing its code, then scan again.")
    if any(f["off"] for f in found):
        notes.append("Scripts marked “off” are disabled in the file. They matter only if something turns them on.")
    result = "breaks" if count["breaks"] else "old" if count["old"] or old else "check" if count["check"] else "nothing found"
    return {"result": result, "counts": count, "scripts_read": len(scripts), "already_on": on, "old_chat_setting": old,
            "commands_spotted": sorted(commands), "findings": found, "notes": notes}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("paths", nargs="+", help=".rbxlx, .rbxmx, .lua or .luau files, or folders")
    ap.add_argument("--out", help="also write an HTML report here")
    ap.add_argument("--limit", type=int, default=60, help="most findings to print (the report shows all)")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # Windows may otherwise fail on non-Latin text
    try:
        r = run(a.paths)
        if a.out:
            pathlib.Path(a.out).write_text(page.page(r, RULES, ", ".join(pathlib.Path(p).resolve().name for p in a.paths)), "utf-8")
    except (ValueError, OSError) as err:
        sys.exit(f"Error: {err}")
    total = len(r["findings"])
    r["findings"] = [{k: v for k, v in f.items() if v is not False} for f in r["findings"][:a.limit]]
    if total > a.limit:
        r["not_printed"] = total - a.limit
    print(json.dumps(r, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
