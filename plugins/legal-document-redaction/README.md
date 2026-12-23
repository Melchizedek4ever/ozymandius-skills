# Legal Document Redaction

Redact Word, PDF and text files, and check that the details are really gone.

- Deletes the text itself instead of covering it with a black box
- Finds failed redactions in PDFs and Word files, including ones you received
- Removes tracked changes (with your approval), comments, hidden text and file properties
- Replaces names with the same stand-in in every document, and can put them back in Word and text files
- Ranks a whole folder by risk
- Writes a report and log that never repeat the removed values

**Install:** `python3 -m pip install "pymupdf==1.26.7" lxml` (Python 3.9+). PyMuPDF is separate software under the AGPL or a commercial licence.

**Try:** "Check whether the redactions in this PDF really work" or "Redact this folder for a federal court filing."

## Limits

- Scanned pages, password-protected files, embedded files and some forms are refused, not half-checked.
- Black shapes drawn over text in Word are not detected. Images are not read.
- It finds only the names you list, plus hints. A person must read every clean file before it is filed or shared.
- The script works on your computer. The AI agent sees the script's masked results, and a masked copy if you allow it. Anything you paste or upload into a chat reaches your AI provider.
- This is not legal advice and does not guarantee compliance with any rule.

## From the same maker

[Shadow Shield](https://ozymandius.tech/shadow-shield/) is a browser extension for law firms. It helps stop client details being pasted into public AI tools and keeps an audit log. Made by Ozymandius.

## Install in Claude Code

```
/plugin install legal-document-redaction --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius and Shadow Shield names and logos are not licensed for use on other products.
