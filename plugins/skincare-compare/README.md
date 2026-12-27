# Skincare Compare & Filter

See whether the cheaper cream has a similar ingredient list, and whether anything you avoid is in it.

- **Compares up to 8 products** side by side, with the price per 100 ml
- **Finds hidden names:** aloe as Aloe Barbadensis, beeswax as Cera Alba, fragrance as linalool or limonene
- **Shows how alike two lists are,** and which ingredients they share
- **Checks what you own,** so you don't buy the same active twice

**Try:** "Compare these three serums. I avoid fragrance and drying alcohol." Then paste the ingredient lists and prices.

Needs Python 3.9+. Nothing else to install.

![Three serums compared with a cream already owned](screenshots/1-compare-serums.png)

![Avoided ingredients found under other names](screenshots/2-hidden-names.png)

## Limits

- Labels rarely show amounts. Similar lists do not mean the same results.
- "Not on the label" does not mean safe for you. If you have an allergy, check the pack and ask the brand, your doctor or a pharmacist.
- It needs the full ingredient list. It does not look products up.
- It is not medical advice.
- The script makes no network connections. Anything you share in chat goes to your AI provider, like any other message.

## Install in Claude Code

```
/plugin install skincare-compare --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
