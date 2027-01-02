# Shadow AI Matter Redactor

Check what leaves for an outside AI, and keep the matter at home.

- Replaces names, matter and docket numbers, fees, tax IDs and clause wording with tokens
- Blocks privilege headers, raw attachments and hidden or encoded text
- Puts real values back on your own computer, and points out tokens the AI made up
- Keeps the token map in memory only, for one run
- Lets a blocked text out only with a signed approval, and writes a receipt
- Connects to `privilege-redaction-gate` and `automation-payload-guard`

**Install:** Node 20.19 or later, then `npm install` in the skill folder. Run `npx --no-install shadow-ai-matter-redactor --input examples/prompt.txt --json` to see it work.

**Try:** "Before this prompt goes to the model, take out everything that points to our client."

## Limits

- Names in lower case that are not on your list can slip through.
- It hides names and numbers, not unusual facts that give a matter away.
- It is made for English text, and sees only what is sent through it.
- For whole PDF and Word files, use it together with `privilege-redaction-gate`.

## Install in Claude Code

```
/plugin install shadow-ai-matter-redactor --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
