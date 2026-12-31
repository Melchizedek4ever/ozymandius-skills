# Privilege Redaction Gate

Check a legal document on your own computer before an AI reads it.

- Swaps names, ID numbers, accounts, addresses and case numbers for tokens such as `[CLIENT_01]`
- Reads text, Word, PDF and picture files, and leaves file properties, comments, deleted text and photo data behind
- Holds the file for a person when a page is scanned, a file is damaged or a word may be an unlisted name
- Puts the real values back into the AI's reply from an encrypted file only you can open
- Writes a receipt with counts and a file fingerprint, never the details themselves

**Install:** Node 20.19 or later, then `npm install` in the skill folder.

**Try:** "Run this intake memo through the privilege gate, then list the legal issues."

## Limits

- It can miss a name you did not list, above all at the start of a sentence or in lower case. List your names in a rules file.
- Scans and pictures need text from a person or a local OCR tool.
- The output is plain text, not a redacted Word or PDF file. For that, use `legal-document-redaction`.
- It is not legal advice and does not by itself preserve privilege.

## Install in Claude Code

```
/plugin install privilege-redaction-gate --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT) and Mozilla's PDF.js (Apache-2.0), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
