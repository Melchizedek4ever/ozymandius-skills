# Automation Payload Guard

Stop workflows from finishing green while passing on broken data.

- Checks each payload against a fixed contract for its workflow step
- Finds renamed keys, nulls, wrong types and lost IDs such as "undefined"
- Adds up money exactly, with the right decimal places for each currency
- Blocks another tenant's data, repeated webhooks and unknown or expired contracts
- Quarantines what fails, with a redacted report instead of the payload

**Install:** Node 20.19 or later, then `npm install` in the skill folder. Run `node examples/demo.mjs` to see it work.

**Try:** "Our n8n invoice flow shows success but the totals are wrong. Put a check before the accounting step."

## Limits

- It checks shape and arithmetic. A wrong amount in the right form passes.
- n8n Cloud and Make need a small web service of your own to run it.
- It hides sensitive fields by name and pattern. List free-text fields in the contract.

## Install in Claude Code

```
/plugin install automation-payload-guard --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
