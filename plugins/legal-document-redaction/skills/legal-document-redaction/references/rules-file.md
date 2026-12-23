# Rules file

A JSON file. Every setting is optional.

```json
{
  "names": [
    {"name": "Eleanor M. Hargrove", "aliases": ["Ms. Hargrove", "Eleanor Hargrove", "Hargrove"]},
    {"name": "Brightline Logistics, Inc.", "aliases": ["Brightline"], "kind": "company"},
    {"name": "Sophie Pham", "aliases": ["Sophie"], "minor": true}
  ],
  "matter_codes": ["M-####-###"],
  "keywords": ["Project Titan"],
  "extra": [{"text": "88 Linden Court", "type": "ADDRESS"}],
  "keep": ["intake@firm.example"],
  "redact_ids": [],
  "keep_ids": []
}
```

| Setting | Meaning |
|---|---|
| `names` | Replaced by "Person A", "Company A" and so on, the same way in every file. `as` sets your own stand-in. `"as": "[REDACTED:NAME]"` removes the name with no way back. |
| `aliases` | Other forms of the same name. Only listed forms are replaced. Leftover parts, such as a surname alone, are reported for a decision. |
| `minor` | In court mode, the name becomes initials. |
| `matter_codes` | `#` stands for one digit. |
| `keywords` | Whole words or phrases, in any letter case. |
| `extra` | Exact text to remove, with a label. |
| `keep` | Exact text to leave in. |
| `redact_ids`, `keep_ids` | Ids of items from the scan. The decision applies to that value in every file. |

## Found without being listed

Removed: Social Security numbers, labelled tax ids, bank accounts, routing, passport and driver's licence numbers, valid IBANs, card numbers that pass the checksum, email addresses, US phone numbers, international numbers starting with +, and dates labelled as a birth date. A value found by its label is also removed where the label is missing.

Reported for a decision: street addresses, names after Mr/Ms/Dr, wording that suggests a child, card-like numbers that fail the checksum, and unlabelled tax-id-like numbers.

Not found: names nobody listed, medical details, values split across table cells or paragraphs, and anything inside a picture.
