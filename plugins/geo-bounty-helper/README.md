# Geo Bounty Helper

Go from an open Geo bounty to a draft that is ready to submit.

- **Finds open bounties** by topic, simplest first
- **Checks every source** and shows which words of a name are not on the page
- **Finds missing fields,** wrong formats, placeholders and repeated items
- **Reads the brief for you** and points out requirements that do not match it
- **Guides safe edits** in Geo, and asks before anything is submitted

**Try:** "Find me an easy Geo bounty about music." Or: "Check my Geo draft before I submit it."

Needs Python 3.9+. Reading PDF sources also needs the free pypdf package. Submitting needs a Geo account; finding bounties and checking drafts do not.

![A made-up example draft with items to fix](screenshots/1-draft-check.png)

![Real entries that Geo's reviewers sent back](screenshots/2-real-rejections.png)

## Limits

- It cannot tell whether a source supports a claim. It looks for names, numbers and years, and you still need to read the source.
- "Look again" is a prompt, not a verdict. In our test it marked all 16 entries Geo had rejected over their sources, and also about a third of accepted ones.
- The scripts do not check what is already in Geo. Your AI agent does that through Geo's own tools, once connected.
- Geo's points have no monetary value under its terms, and nothing here promises that a submission will be accepted.
- The scripts read Geo's public bounty pages and the source pages in your draft. Anything you share in chat goes to your AI provider, like any other message.

Includes guides from Geo's official skill, copyright 2026 GEO Browser, PB LLC, under the MIT licence. This is an independent skill, not made or endorsed by Geo.

## Install in Claude Code

```
/plugin install geo-bounty-helper --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. The guides in `references/geo` are Geo's, under the MIT licence.

The Ozymandius name and logo are not licensed for use on other products.
