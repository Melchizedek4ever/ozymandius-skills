# Share-Ready

Get Word and PDF files ready to send, on your own computer.

- **Check** what a file reveals: tracked changes, comments, author names, hidden text, scripts, attachments, earlier saved versions
- **Clean** it into a new copy, then reopen the copy to confirm the hidden data is gone
- **Compare** two versions word by word, even a Word file against a PDF
- **Merge and split** PDFs
- **Number** pages, or add Bates numbers that run across files

**Install:** `python3 -m pip install "pymupdf==1.26.7" lxml` (Python 3.10+), or use `uv run` and skip the install. PyMuPDF is separate software under the AGPL or a commercial licence.

**Try:** "What does this contract reveal before I send it?" or "What changed between these two versions?"

![Checking and cleaning a contract](screenshots/1-check-and-clean.png)

![A comparison report](screenshots/2-compare.png)

## Limits

- It does not redact. Names and numbers in the visible text stay.
- Word (`.docx`) and PDF only for check and clean. Merging, splitting and numbering are for PDFs.
- Embedded files, hidden layers, white text and photo location data are reported, not removed.
- Comparing covers words, not formatting, images or automatic list numbers. Scanned pages are not read.
- The script works on your computer. The AI agent sees file names and counts. It sees changed text only if you ask it to explain a comparison.
- Open each file once before you send it.

## Install in Claude Code

```
/plugin install share-ready --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
