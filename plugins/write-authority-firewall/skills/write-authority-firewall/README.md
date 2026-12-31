# Write Authority Firewall

Decide what an AI agent may change, and stop the rest.

- Sorts every tool call into read, draft, low-risk, high-risk or destructive
- Limits who may call what, how often, and how much they may spend
- Shows the change before it happens
- Holds risky calls until a person signs that exact change; each signature works once
- Stops when something is missing, broken, late or unclear
- Keeps an audit trail that shows if someone edited it

**Install:** Node 20.19 or later, then `npm install` in the skill folder. Run `node examples/demo.mjs` to see it work.

**Try:** "Put our refund tool behind the write firewall, with approval for every refund and a daily limit."

## Limits

- It guards only the calls sent through it. Keep the tool's credentials away from the agent.
- The built-in state store is for tests and single-process use. Connect your own database for production.
- You write the adapter for each tool. None are included.
- It is a safeguard, not a compliance certificate.

## Install in Claude Code

```
/plugin install write-authority-firewall --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
