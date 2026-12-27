# EU Fragrance Label Check

Check whether your cosmetic label names every fragrance allergen the EU now asks for.

- **Covers all 81 entries** that must be named, from the EU law as of 18 May 2026
- **Does the sums:** fragrance dose, added oils and the allergens inside them
- **Checks your label:** missing allergens, and names the EU does not accept
- **Flags bigger problems:** four banned fragrance ingredients, and maximum limits, including the citral and benzyl salicylate limits that start on 1 January 2027

**Try:** "Check my body lotion label for the EU. It has 0.8% fragrance, and here is the supplier's allergen statement."

Needs Python 3.9+. Nothing else to install.

![Label changes for a lavender lotion](screenshots/1-label-check.png)

![A banned ingredient and maximum limits](screenshots/2-banned-and-maximums.png)

## Limits

- It needs the amounts from your supplier. A label alone is not enough.
- It covers fragrance allergen labelling only, not your whole label or safety report.
- It is a checking tool, not legal advice. Ask your responsible person or safety assessor to confirm the final label.
- The script makes no network connections. Anything you share in chat goes to your AI provider, like any other message.

## Install in Claude Code

```
/plugin install fragrance-label-check --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
