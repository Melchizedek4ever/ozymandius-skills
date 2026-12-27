import pathlib, subprocess, sys, tempfile, time, unittest
S = pathlib.Path(__file__).parent.parent / "plugins/roblox-chat-update-checker/skills/roblox-chat-update-checker"
sys.path.insert(0, str(S / "scripts"))
import luau, page, scan
def rules(src): return sorted((f["rule"], f["line"]) for f in scan.scan_source("a", src)[0])
def place(body, chat="", head=""): return f'{head}<roblox version="4"><Item class="TextChatService"><Properties><string name="Name">TextChatService</string>{chat}</Properties></Item>{body}</roblox>'
def script(name, src, extra="", inner=""): return f'<Item class="Script"><Properties><string name="Name">{name}</string><ProtectedString name="Source"><![CDATA[{src}]]></ProtectedString>{extra}</Properties>{inner}</Item>'
def tmp(name, text):
    p = pathlib.Path(tempfile.mkdtemp()) / name; p.write_bytes(text if isinstance(text, bytes) else text.encode()); return p

class T(unittest.TestCase):
    def test_each_listed_api(self):
        self.assertEqual(rules("player.Chatted:Connect(function(m) end)"), [("chatted", 1)])
        self.assertEqual(rules("game.Players.LocalPlayer.Chatted:connect(f)"), [("chatted", 1)])
        self.assertEqual(rules("channel:SendAsync('hi')\npcall(channel.SendAsync, channel, 'hi')"), [("send", 1), ("send", 2)])
        self.assertEqual(rules("props.PrefixText = 'VIP'"), [("prefix", 1)])
        self.assertEqual(rules("TextChatService.OnIncomingMessage = function(m)\nprint(m.Text, m.Translation)\nend"), [("incoming", 1), ("text", 2)])

    def test_other_text_properties_are_left_alone(self):
        self.assertEqual(rules("label.Text = 'x'\nlocal message = box\nprint(message.Text)\nbox.PlaceholderText = 'chat'"), [])
        self.assertEqual(rules("TCS.MessageReceived:Connect(function(message)\n label.Text = message.TextSource.Name\nend)\nprint(message.Text)"), [])

    def test_function_ends_are_followed(self):
        src = "ch.MessageReceived:Connect(function(m)\n if a then b() end\n for i = 1, 2 do c() end\n repeat d() until e\n local x = if a then 1 else 2\n while z do y() end\n print(m.Text)\nend)\nprint(m.Text)"
        self.assertEqual(rules(src), [("text", 7)])

    def test_named_and_typed_handlers(self):
        self.assertEqual(rules("local function onMsg(m: TextChatMessage, n)\n print(m.Text)\nend\nch.MessageReceived:Connect(onMsg)"), [("text", 2)])
        self.assertEqual(rules("function Mod.onMsg(m)\n print(m.Text)\nend\nch.MessageReceived:Connect(Mod.onMsg)"), [("text", 2)])
        self.assertEqual(rules("local h = function(a, msg: TextChatMessage)\n return msg.Text\nend"), [("text", 2)])
        self.assertEqual(rules("local m = ch.MessageReceived:Wait()\nprint(m.Text)"), [("text", 2)])
        self.assertEqual(rules("ch.ShouldDeliverCallback = function(m, target)\n return m.Text ~= ''\nend"), [("text", 2)])

    def test_unfollowed_messages_are_only_a_check(self):
        self.assertEqual(rules("ch.MessageReceived:Connect(Other.handle)"), [("passed", 1)])
        self.assertEqual(rules("ch.MessageReceived:Connect(function(m)\n log(m)\nend)"), [("passed", 2)])
        self.assertEqual(scan.RULES["passed"][0], "check")

    def test_comments_and_strings_do_not_count(self):
        self.assertEqual(rules("-- p.Chatted:Connect(f)\n--[[ ch:SendAsync() \n]] local s = 'p.Chatted:Connect(f)' .. [==[ x.PrefixText ]] ]==]\nprint(\"it\\\"s .PrefixText\")"), [])
        self.assertEqual(rules("local s = `hi {m.PrefixText} and { {a = `{x.PrefixText}`} } .PrefixText`\nq.PrefixText = 1"), [("prefix", 1), ("prefix", 2)])
        code, _ = luau.mask("a 'b' --c\nd"); self.assertEqual((len(code), code.count("\n")), (11, 1))
        for bad in ("'", "`{", "`{`", "--[[", "[[", "}}}", "`\\", "function(", "x.MessageReceived:Connect(function"): rules(bad)

    def test_defining_or_clearing_is_not_use(self):
        self.assertEqual(rules("function Net:SendAsync(x) end\nTextChatService.OnIncomingMessage = nil\nconns.Chatted = 1"), [])
        self.assertEqual(rules("if conns.Chatted then x() end"), [("maybe", 1)])

    def test_old_chat_and_hidden_code(self):
        self.assertEqual(rules("StarterGui:SetCore('ChatMakeSystemMessage', t)\nChat:Chat(head, 'hi')\nrequire(123)\nrequire(script.Mod)\nrequire('rbxassetid://5')\ngame.Chat.Chatted:Connect(f)"), [("hidden", 3), ("hidden", 5), ("old", 1), ("old", 2), ("old", 6)])

    def test_text_outside_chat(self):
        self.assertEqual(rules("box.FocusLost:Connect(function() ev:FireServer(box.Text) end)"), [("sent", 1)])
        self.assertEqual(rules("local r = TextService:FilterStringAsync(t, id)\nr:GetNonChatStringForBroadcastAsync()"), [("surface", 1)])

    def test_commands_only_from_scripts_that_read_chat(self):
        chat = "p.Chatted:Connect(function(m) if m == '/kill' or m:sub(1,5) == ';fly ' or m == ':)' then end end)"
        self.assertEqual(scan.scan_source("a", chat)[1], ["/kill", ";fly"]); self.assertEqual(scan.scan_source("a", "x = '/kill'")[1], [])

    def test_large_files_stay_fast(self):
        start = time.time(); rules("--[[" + " x" * 400000 + "]]\n" + "local a = {" + "1, " * 200000 + "}\np.Chatted:Connect(f)"); self.assertLess(time.time() - start, 15)

    def test_place_file(self):
        body = script("Outer", "x()", inner=script("Tags", "a\nb.PrefixText = 1 -- <x>", '<bool name="Disabled">true</bool>'))
        r = scan.run([tmp("g.rbxlx", place(body, '<token name="ChatVersion">0</token><token name="PlatformIntegratedChat">2</token>'))])
        f = r["findings"][0]; self.assertEqual((f["script"], f["line"], f["off"], r["scripts_read"]), ("Outer/Tags", 2, True, 2))
        self.assertTrue(r["old_chat_setting"] and r["already_on"])
        r = scan.run([tmp("g.rbxlx", place(body, '<token name="ChatVersion">1</token><token name="PlatformIntegratedChat">0</token>'))]); self.assertFalse(r["old_chat_setting"] or r["already_on"])

    def test_untrusted_and_broken_files(self):
        for name, text, says in (("a.rbxlx", place("", head='<!DOCTYPE x [<!ENTITY a "b">]>'), "unusual"), ("a.rbxlx", "<roblox><Item>", "could not be read"), ("a.rbxl", b"<roblox!\x89", "binary"), ("a.rbxlx", b"<roblox!\x89", "binary"), ("a.txt", "x", "No scripts")):
            with self.assertRaisesRegex(ValueError, says): scan.run([tmp(name, text)])
        ok = scan.run([tmp("a.rbxlx", place(script("S\x02", "local t = '<!DOCTYPE html> <!ENTITY'\x01")))]); self.assertEqual(ok["scripts_read"], 1)

    def test_folder(self):
        d = pathlib.Path(tempfile.mkdtemp())
        for n, t in (("src/a.server.luau", "p.Chatted:Connect(f)"), ("Packages/x/b.lua", "p.Chatted:Connect(f)"), ("bad.rbxlx", "<roblox"), ("m.rbxm", "<roblox!"), ("default.project.json", '{"$properties": {"ChatVersion": "LegacyChatService"}}')):
            (d / n).parent.mkdir(parents=True, exist_ok=True); (d / n).write_text(t)
        r = scan.run([d]); self.assertEqual([(f["script"], f["addon"]) for f in r["findings"]], [("src/a.server.luau", False), ("Packages/x/b.lua", True)])
        self.assertTrue(r["old_chat_setting"]); self.assertIn("m.rbxm", " ".join(r["notes"])); self.assertIn("bad.rbxlx", " ".join(r["notes"]))

    def test_report_and_command_line(self):
        d = tmp("g.lua", "x.PrefixText = '<img src=x>'"); out = d.parent / "r.html"
        p = subprocess.run([sys.executable, S / "scripts/scan.py", d, "--out", out], capture_output=True, text=True); self.assertEqual(p.returncode, 0, p.stderr)
        h = out.read_text("utf-8"); self.assertNotIn("<img", h); self.assertIn("&lt;img", h); self.assertIn("1 line to change", h); self.assertNotIn("http", h)
        self.assertEqual(scan.run([tmp("g.lua", "print(1)")])["result"], "nothing found")
        p = subprocess.run([sys.executable, S / "scripts/scan.py", "nope.lua"], capture_output=True, text=True); self.assertEqual((p.returncode, "Traceback" in p.stderr), (1, False))

    def test_non_latin_code_prints_on_windows(self):
        d = tmp("g.lua", "p.Chatted:Connect(f) -- テスト")
        p = subprocess.run([sys.executable, S / "scripts/scan.py", d], capture_output=True, env={"PYTHONIOENCODING": "cp1252"}); self.assertEqual(p.returncode, 0, p.stderr); self.assertIn("テスト", p.stdout.decode("utf-8"))

    def test_example_game(self):
        r = scan.run([S / "references/example-game.txt"]); seen = {f["rule"] for f in r["findings"]}
        self.assertEqual({k for k, v in scan.RULES.items() if v[0] == "breaks"} - seen, set())
        self.assertFalse([f for f in r["findings"] if "Hud" in f["script"]]); self.assertEqual(r["commands_spotted"], ["/speed", ";bring", ";kick"])

if __name__ == "__main__": unittest.main()
