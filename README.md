# Ozymandius skills

Skills for AI agents. The scripts run on your own computer. The document skills make no network connections; the Clarity skill uses Clarinet and npm, which download packages. The YouTube skill can fetch your public channel feed. The Geo skill sends your searches to Geo.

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
| [geo-grounded-facts](plugins/geo-grounded-facts) | Looks up facts in the Geo knowledge graph and shows their sources |
| [roblox-chat-update-checker](plugins/roblox-chat-update-checker) | Finds code that Roblox's 2027 chat change will break |
| [office-accessibility-check](plugins/office-accessibility-check) | Finds and fixes accessibility barriers in Word and PowerPoint files |
| [credit-card-rewards-advisor](plugins/credit-card-rewards-advisor) | Works out which cards, points and miles are worth it, in the US or elsewhere |
| [doc-intake-normalizer](plugins/doc-intake-normalizer) | Turns invoices, purchase orders and receipts into one checked record for n8n, Make or a script |
| [privilege-redaction-gate](plugins/privilege-redaction-gate) | Replaces client identifiers with tokens before an AI reads a legal file, or holds the file for a person |
| [write-authority-firewall](plugins/write-authority-firewall) | Holds an AI agent's payments, changes and deletions until policy and a person allow them |
| [idempotency-ledger-check](plugins/idempotency-ledger-check) | Stops retries, webhook replays and agent loops from doing the same thing twice |
| [automation-payload-guard](plugins/automation-payload-guard) | Stops broken, missing or renamed data from moving between workflow steps |
| [rail-reconciler-skill](plugins/rail-reconciler-skill) | Compares two payment files to the last decimal place and lists every open line |
| [shadow-ai-matter-redactor](plugins/shadow-ai-matter-redactor) | Takes matter details out of prompts and drafts before they leave for an outside AI, or blocks them |
| [outbound-claim-verifier](plugins/outbound-claim-verifier) | Checks every claim in a sales email, proposal or landing page against approved evidence before it goes out |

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
python3 tests/test_geo_facts.py
python3 tests/test_roblox_chat.py
python3 tests/test_office_accessibility.py
python3 tests/test_credit_card_rewards.py
python3 tests/test_doc_intake.py
python3 tests/test_clarity_framework.py
scripts/test_clarity_starters.sh   # needs Clarinet 4.3+ and Node
(cd plugins/privilege-redaction-gate/skills/privilege-redaction-gate && npm ci && npm test)   # Node 20.19+
(cd plugins/write-authority-firewall/skills/write-authority-firewall && npm ci && npm test)   # Node 20.19+
(cd plugins/idempotency-ledger-check/skills/idempotency-ledger-check && npm ci && npm test)   # Node 20.19+
(cd plugins/automation-payload-guard/skills/automation-payload-guard && npm ci && npm test)   # Node 20.19+
(cd plugins/rail-reconciler-skill/skills/rail-reconciler-skill && npm ci && npm test)   # Node 20.19+
(cd plugins/shadow-ai-matter-redactor/skills/shadow-ai-matter-redactor && npm ci && npm test)   # Node 20.19+
(cd plugins/outbound-claim-verifier/skills/outbound-claim-verifier && npm ci && npm test)   # Node 20.19+
node scripts/test_firewall_with_ledger.mjs   # after both skills above are built
scripts/build_zips.sh
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. The starter contracts in the Clarity skill are under the MIT licence, and so is Geo's own guide in the Geo skill.

The Ozymandius and Shadow Shield names and logos are not licensed for use on other products.

Other terms are available from the author. Please open an issue before sending code: outside contributions need a written agreement first.
