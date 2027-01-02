# Matter policy

One JSON file for each matter. Unknown fields are refused. Start from `examples/matter-policy.json`.

| Field | Meaning |
|---|---|
| `schema` | `shadow-ai/matter-policy@1.0.0` |
| `clients` | At least one. A name, or `{ "name", "aliases", "kind" }`. `kind` is `person` or `company` |
| `counterparties`, `counsel` | The same form. May be empty, but must be there |
| `matter_ids` | Exact matter numbers |
| `matter_patterns` | Number formats, with `#` for each digit: `HL-####-###` |
| `blocklist` | Project names, code names and anything else that may never leave |
| `clauses` | Your own clause wording. Six words in a row are enough to find a copy |
| `keep` | Harmless words that look like names, such as a court or a city |
| `unlisted_names` | `tokenize` (default), or `block` to stop at any unknown name |
| `vault_minutes` | How long the token map lives. 30 by default |
| `approvers` | `{ "partner-1": "<public key>" }`. Empty means that nothing can be overridden |
| `max_override_hours` | Longest life of an override. 24 by default |

## How listed names are found

- Full names and aliases: in any case, with any spacing or punctuation, with or without accents.
- A company also without its ending: "Bluewater Tile" for "Bluewater Tile LLC". Its first word is also found if it is capitalised.
- A person's first name and surname alone, if capitalised. An ordinary word such as "May" is not searched for alone. Add an alias if it matters.
- Inside other words, such as `BluewaterTile2026`: this is replaced or blocked.

Add initials, nicknames, trading names and ticker symbols as aliases.

## Keep it safe

The policy lists everything that must stay secret. Keep it on a local disk, out of version control, and out of any AI chat.
