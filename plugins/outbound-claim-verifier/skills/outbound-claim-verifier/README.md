# Outbound Claim Verifier

Check every claim in a sales email, proposal or landing page before it goes out.

- Splits a draft into single claims: figures, client names, features, prices, compliance and dates
- Checks each claim against case studies, rate cards and attestations that you approved
- Blocks absolute guarantees, client names without permission, personal data and open placeholders
- Offers an approved sentence in place of each claim that fails
- Checks opt-out, postal address and suppressed recipients for cold email
- Connects to `write-authority-firewall`, `privilege-redaction-gate` and `shadow-ai-matter-redactor`

**Install:** Node 20.19 or later, then `npm install` in the skill folder. Run `npx --no-install outbound-claim-verifier --draft examples/draft-risky.txt --registry examples/registry.json` to see it work.

**Try:** "Check this cold email against our evidence registry before we send it."

## Limits

- It checks a draft against your registry, not against the world.
- It works with patterns. It can miss claims made by hint, and it stops some harmless sentences.
- It is made for English text, and does not read images or attachments.
- The opt-out and address checks are not legal advice.

## Install in Claude Code

```
/plugin install outbound-claim-verifier --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
