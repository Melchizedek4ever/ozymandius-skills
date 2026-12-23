# Ozymandius skills

Document skills for AI agents. The scripts run on your own computer and make no network connections.

| Skill | What it does |
|---|---|
| [legal-document-redaction](plugins/legal-document-redaction) | Redacts Word, PDF and text files, and finds redactions that failed |
| [invoice-extract-and-review](plugins/invoice-extract-and-review) | Turns invoices into a checked CSV ledger |

## Install

Any agent: `npx skills add Melchizedek4ever/ozymandius-skills`

Claude Code:

```
/plugin marketplace add Melchizedek4ever/ozymandius-skills
/plugin install legal-document-redaction@ozymandius-skills
```

## Development

Each skill lives in `plugins/<name>/skills/<name>/`.

```
pip install -r requirements-dev.txt
scripts/test_redaction.sh
python3 tests/test_check_invoices.py
scripts/build_zips.sh
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius and Shadow Shield names and logos are not licensed for use on other products.

Other terms are available from the author. Please open an issue before sending code: outside contributions need a written agreement first.
