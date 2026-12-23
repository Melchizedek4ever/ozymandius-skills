# Record format

| Field | Type | Notes |
|---|---|---|
| `source` | string | File path or email message ID. Required. |
| `invoice_number` | string | Exactly as printed |
| `vendor_name` | string | The party asking for payment, not the customer |
| `vendor_email` | string | |
| `issue_date`, `due_date` | string | YYYY-MM-DD. If 03/04/2026 could be read two ways, choose by vendor country and list the field as uncertain |
| `currency` | string | ISO 4217 code. A bare `$` may not be USD: if nothing else settles it, list as uncertain |
| `subtotal` | number | Before tax, after line discounts |
| `tax_amount` | number | All taxes combined |
| `other_charges` | number | Shipping and fees minus invoice-level discounts; may be negative |
| `total_amount` | number | Invoice total, not the balance left after part payment |
| `line_items` | array | `{description, quantity, unit_price, total}` |
| `payment_terms`, `po_number` | string | |
| `account_last4` | string | Last 4 characters of the payee account or IBAN. Never record the full number |
| `uncertain_fields` | array | Names of fields you are not sure of |

Missing values are `null`. Write numbers without currency symbols or thousands separators (`1.234,50` becomes `1234.50`).

```json
[{"source": "acme-104.pdf", "invoice_number": "INV-104", "vendor_name": "Acme Ltd",
  "vendor_email": null, "issue_date": "2026-03-01", "due_date": "2026-03-31",
  "currency": "USD", "subtotal": 200.00, "tax_amount": 20.00, "other_charges": null,
  "total_amount": 220.00,
  "line_items": [{"description": "Paper", "quantity": 4, "unit_price": 50.00, "total": 200.00}],
  "payment_terms": "Net 30", "po_number": null, "account_last4": "6789",
  "uncertain_fields": []}]
```
