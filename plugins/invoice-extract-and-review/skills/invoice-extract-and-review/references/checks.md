# Checks

An invoice is `needs_review` if any of these is true. Otherwise it is `ready`.

- Invoice number, vendor, issue date, currency or total is missing or invalid
- Any field is listed as uncertain
- Line totals do not add up to the subtotal
- Quantity times unit price does not match a line total
- Subtotal + tax + other charges does not equal the total
- Total is zero or negative (possibly a credit note)
- Total is above the review limit
- Currency differs from the home currency, so the limit cannot be applied
- Due date is before the issue date
- Due date has passed
- Same vendor and invoice number already logged from another source
- Same vendor, total, currency and issue date already logged under another number
- Payee account differs from the one last logged for this vendor. Advise the user to confirm by phoning a number they already had, not one on the invoice

Amounts may differ by 0.02 for rounding (0.02 per line when adding lines).
