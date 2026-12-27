# Ozymandius skills

Skills for AI agents. The scripts run on your own computer. The document skills make no network connections; the Clarity skill uses Clarinet and npm, which download packages. The YouTube skill can fetch your public channel feed. The Geo skill reads public bounties and the source pages in your draft.

| Skill | What it does |
|---|---|
| [legal-document-redaction](plugins/legal-document-redaction) | Redacts Word, PDF and text files, and finds redactions that failed |
| [share-ready](plugins/share-ready) | Cleans hidden data from Word and PDF files, compares versions, joins, splits and numbers PDFs |
| [invoice-extract-and-review](plugins/invoice-extract-and-review) | Turns invoices into a checked CSV ledger |
| [clarity-framework](plugins/clarity-framework) | Builds and checks Clarity 7 smart contracts on Stacks |
| [dress-hair-match](plugins/dress-hair-match) | Suggests hairstyles for a dress, with a sketched lookbook |
| [will-it-fit](plugins/will-it-fit) | Picks a clothing size by comparing your measurements with size charts |
| [skincare-compare](plugins/skincare-compare) | Compares skincare by ingredients and price, and filters out what you avoid |
| [channel-sameness-check](plugins/channel-sameness-check) | Finds YouTube videos that look made from one template |
| [geo-bounty-helper](plugins/geo-bounty-helper) | Finds Geo knowledge graph bounties and checks a draft before you submit it |

## Install

Any agent: `npx skills add Melchizedek4ever/ozymandius-skills`

Claude Code:

```
/plugin marketplace add Melchizedek4ever/ozymandius-skills
/plugin install legal-document-redaction@ozymandius-skills
```

## Development

Each skill lives in `plugins/<name>/skills/<name>/`. Three scripts are shared by the redaction and Share-Ready skills. Edit them in the redaction skill, then copy them over: a test fails if they differ.

```
pip install -r requirements-dev.txt
scripts/test_redaction.sh
scripts/test_share_ready.sh
python3 tests/test_check_invoices.py
python3 tests/test_dress_hair_match.py
python3 tests/test_will_it_fit.py
python3 tests/test_skincare_compare.py
python3 tests/test_channel_sameness.py
python3 tests/test_geo_bounty.py
python3 tests/test_clarity_framework.py
scripts/test_clarity_starters.sh   # needs Clarinet 4.3+ and Node
scripts/build_zips.sh
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. The starter contracts in the Clarity skill are under the MIT licence, and so are Geo's own guides in the Geo skill.

The Ozymandius and Shadow Shield names and logos are not licensed for use on other products.

Other terms are available from the author. Please open an issue before sending code: outside contributions need a written agreement first.
