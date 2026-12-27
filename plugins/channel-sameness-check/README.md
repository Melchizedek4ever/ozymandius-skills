# Channel Sameness Check

See which of your YouTube videos look made from the same template, before a reviewer does.

- **Compares your scripts** and shows repeated wording side by side, even when only the names change
- **Finds title patterns** you have used three or more times
- **Spots thumbnails** that look nearly the same
- **Tells you what to change first,** starting with the most repeated videos
- **Checks a new script** against your older ones before you film

**Try:** "Check whether my last 15 videos are too similar. My scripts are in this folder." Then share your channel ID.

Needs Python 3.9+. Comparing thumbnails also needs the free Pillow package.

![Report for a made-up example channel](screenshots/1-report.png)

![Repeated wording shown side by side](screenshots/2-repeated-wording.png)

## Limits

- It does not predict YouTube's decision. The cut-offs are ours, and YouTube has not published any.
- It compares your videos with each other. It does not look for clips or text reused from other people.
- It needs your scripts or captions for the most useful check. It does not download them.
- Two videos can tell the same story in different words. Your AI assistant reads for that, and its view is an opinion.
- Only the step that fetches your titles and thumbnails goes online, and it contacts YouTube without signing in. Anything you share in chat goes to your AI provider, like any other message.

Not made or endorsed by YouTube.

## Install in Claude Code

```
/plugin install channel-sameness-check --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
