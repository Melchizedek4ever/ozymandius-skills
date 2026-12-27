# Channel Sameness Check

See which of your YouTube videos look made from the same template, before a reviewer does.

- **Compares your scripts** and shows repeated wording side by side, even when only the names change
- **Finds title patterns** you have used three or more times
- **Spots thumbnails** that look nearly the same
- **Tells you what to change first,** starting with the most repeated videos
- **Checks a new script** against your older ones before you film

**Try:** "Check whether my last 15 videos are too similar. My scripts are in this folder." Then share your channel ID.

Needs Python 3.9+. Comparing thumbnails also needs the free Pillow package.

## Limits

- It does not predict YouTube's decision. The cut-offs are ours, and YouTube has not published any.
- It compares your videos with each other. It does not look for clips or text reused from other people.
- It needs your scripts or captions for the most useful check. It does not download them.
- Two videos can tell the same story in different words. Your AI assistant reads for that, and its view is an opinion.
- Only the step that fetches your titles and thumbnails goes online, and it contacts YouTube without signing in. Anything you share in chat goes to your AI provider, like any other message.

Not made or endorsed by YouTube.
