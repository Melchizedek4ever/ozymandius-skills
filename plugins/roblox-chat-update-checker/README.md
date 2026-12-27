# Roblox Chat Update Checker

Find out what Roblox's new chat will break in your game, before it becomes required in May 2027.

- **Lists every affected line** in your scripts, with the reason
- **Gives Roblox's own replacement** for each, and says when there isn't one yet
- **Spots your chat commands** so none get missed when you move them
- **Points out signs, pet names and typed text** that need checking against today's rules
- **Helps rewrite the code** with your AI assistant

**Try:** "Check whether my Roblox game is ready for the new chat system." Then share your game saved as `.rbxlx`, or your code folder.

Needs Python 3.9+. In Studio, choose File > Save to File As and pick the `.rbxlx` type.

![Report for a made-up example game](screenshots/1-report.png)

![Commands and things to check by hand](screenshots/2-check-yourself.png)

## Limits

- It reads code. It cannot see how your game behaves, so test in Studio before you rely on it.
- It cannot open binary `.rbxl` files, or see code that loads from an asset ID.
- It follows a message inside one script, not into other modules. It tells you where to look.
- It does not show that a game follows Roblox's rules, and it cannot prevent or explain a takedown.
- Roblox is still changing the plan. The rules here were read on 27 December 2026.
- The scan stays on your computer. Anything you share in chat goes to your AI provider, like any other message.

Not made or endorsed by Roblox.

## Install in Claude Code

```
/plugin install roblox-chat-update-checker --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
