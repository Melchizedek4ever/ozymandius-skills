# Invoice Extract and Review

Turn a folder of PDF or image invoices into a checked CSV ledger, with the ones that need a decision at the top.

- Extracts vendor, dates, totals, tax, line items and PO number
- Checks that line items, subtotal, tax and total add up
- Flags possible duplicates, overdue invoices, totals above your limit and changed payee accounts
- Never logs the same invoice twice, and records who approved or rejected each one

**Needs:** Python 3.9+ and an agent that can read PDFs and images. The check script uses only the standard library and makes no network connections. Your agent reads the invoices, so their contents reach your AI provider.

**Try:** "Check the invoices in this folder before I pay them."

## Limits

- It does not pay invoices, prove an invoice is genuine, or replace an accountant.
- It does not convert currencies. Invoices outside your home currency go to review.
- Poor scans can be misread, so uncertain fields go to review.

## Install in Claude Code

```
/plugin install invoice-extract-and-review --marketplace Melchizedek4ever/ozymandius-skills
```
