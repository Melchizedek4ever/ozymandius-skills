# Settings

One JSON file. Unknown fields are refused, so a typing mistake cannot switch a check off. Start from `examples/settings.json`.

| Field | Meaning |
|---|---|
| `schema` | `rail-reconciler/config@1.0.0` |
| `run_id` | Your name for the run: letters, digits, `-` and `_` |
| `as_of` | Time of the reconciliation, with time zone. A row dated later stops the run |
| `left`, `right` | The two sources, see below |
| `same_amount.days` | How far apart two dates may be, 0 to 31 |
| `same_amount.use` | `suggest` keeps such pairs open. `accept` matches them, if only one pair is possible |
| `confirmed` | Matches a person decided on: `left` and `right` (row ids), `by`, `reason` |
| `previous` | `{ "path": ..., "sha256": ... }` of the last `open-items.json`, or `null` for the first run |
| `precision` | Decimal places of a currency or token, if they differ from the usual: `{ "USDC": 6 }` |

## A source

| Field | Meaning |
|---|---|
| `name`, `rail` | `rail` is `ledger`, `bank`, `card_processor`, `ach`, `sepa`, `wire`, `instant`, `stablecoin` or `other` |
| `path` | Relative to the settings file, in the same folder or below it |
| `sha256` | Optional. If it is there, the file must match |
| `delimiter` | `,` `;` `\t` or `|` |
| `header_row` | Row with the column names. Usually 1 |
| `decimal` | `.` or `,` |
| `date_format` | `YYYY-MM-DD`, `DD/MM/YYYY`, `MM/DD/YYYY` or `DD.MM.YYYY` |
| `columns.id` | Column with a unique id, or `null` if there is none |
| `columns.date` | Date column |
| `columns.amount` | One column with a sign, or `{ "out": ..., "in": ... }` |
| `columns.fee` | Optional. Only used to explain a difference |
| `currency` | `{ "fixed": "EUR" }` or `{ "column": ... }` |
| `reference` | `{ "column": ..., "starts_with": ... }` or `null`. With `starts_with` it is the one word in the cell that starts so, such as `po_` |
| `flip_sign` | `true` if this file shows money in as negative |
| `states` | For each state or type column: values to `count`, values that are `pending`, values to `leave_out`. Any other value stops the run |
| `balances` | `{ "EUR": { "opening": "0.00", "closing": "10.00" } }`, or `null` if the source prints none |

## Questions to ask the user

- Is the amount gross or net of fees? Both sides must mean the same thing.
- Is 03/04 the third of April or the fourth of March?
- Which types are internal and must be left out, such as the payout row in a processor's own export?
- Which word do both files share for one payment?
