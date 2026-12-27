# Geo Grounded Facts

Answers from the Geo knowledge graph, with sources, or a plain "Geo doesn't have it".

- **Finds the right entry** and says when a result is only a near match
- **Shows the source** behind each entry, with links you can open
- **Separates facts from claims,** so a tweet or opinion is not reported as true
- **Compares entries** and points out where they disagree
- **Lists and filters** entries, such as companies founded since 2021

**Try:** "What does Geo know about Anthropic? Show the sources." Or: "Does Geo have evidence that magnesium helps sleep?"

Needs Python 3.9+. No account or key to start.

![A claim from Geo, marked as a claim](screenshots/1-claim.png)

![Two Geo entries for one company, compared](screenshots/2-compare.png)

## Limits

- Geo holds what its contributors entered. It has gaps and errors, and a source link does not prove the source says so.
- Without a key, Geo allows about 150 to 300 lookups per internet address, once. After that you need a key from a Geo account.
- Some facts have no source, unit or date. The skill says so instead of guessing.
- Sources attached to a single fact, rather than to the whole entry, may not be shown.
- Your searches go to Geo, and anything you share in chat goes to your AI provider.
- It only reads. It does not add or change anything in Geo.

Includes a guide from Geo's official skill, copyright 2026 GEO Browser, PB LLC, under the MIT licence. This is an independent skill, not made or endorsed by Geo.

## Install in Claude Code

```
/plugin install geo-grounded-facts --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. The guide in `references/geo` is Geo's, under the MIT licence.

The Ozymandius name and logo are not licensed for use on other products.
