# Document Intake Normalizer

Turn invoices, purchase orders, receipts and credit notes of any layout into one checked record, with no template for each vendor.

- **Masks private numbers first:** bank, card and tax numbers, emails, labelled phone numbers, and client names you list
- **Shows its source:** every value carries the quote it came from, and invented values are caught
- **Checks the sums:** lines, subtotal, tax, discounts and total
- **Marks gaps plainly** as missing or unreadable, and asks only what blocks posting
- **Spots repeats:** the same document gets the same key each time it arrives
- **Stops for a person** when totals do not add up, bank details change, a client matter appears, or a document tries to instruct the AI

**Try:** "Read the invoices in this folder and tell me which ones are ready for accounts payable." Or: "Build the intake step for my n8n invoice workflow."

Needs Python 3.9+ and an AI agent that can read your files. No packages, and the script makes no network connections.

![A clean invoice and its checked record](screenshots/1-clean-invoice.png)

![A damaged scan that stops for a person](screenshots/2-stopped-scan.png)

## Limits

- It does not run OCR. Your AI agent or another tool supplies the text.
- Masking protects data from an AI only if it runs before the AI sees the document.
- Masking and hidden-instruction checks match patterns, mostly in English. Names, addresses and unlabelled numbers can pass.
- It cannot tell that bank details changed unless the document says so.
- `ready` means the record is sound. It does not mean the bill is genuine, owed or approved.

The example companies and documents are made up.

## Install in Claude Code

```
/plugin install doc-intake-normalizer --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
