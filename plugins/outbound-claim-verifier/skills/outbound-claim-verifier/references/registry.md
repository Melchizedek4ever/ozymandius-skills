# The evidence registry

One JSON file. Unknown fields are refused, so a typing mistake cannot switch a check off. See `examples/registry.json`.

## Top level

| Field | Meaning |
|---|---|
| `schema` | `outbound-claims/registry@1.0.0` |
| `registry_id` | Your name for it |
| `expires_on` | After this day every draft is blocked until someone has reviewed the file |
| `sender.names` | Your company, products and people who sign |
| `sender.contacts` | Your own addresses, phone numbers and links that may stand in a draft |
| `sender.postal_address` | Needed in a cold email, written as it stands there. `null` if there is none; cold emails are then blocked |
| `allowed_names` | Tools, places and partners that are **not** customers |
| `confidential_names` | Names that may never leave, such as project names |
| `matter_patterns` | Formats of internal numbers. Each `#` is a digit: `LL-####-###` |
| `suppressed` | Addresses, or domains as `@example.com`, that asked for no more mail |
| `records` | The evidence |

## Every record

| Field | Meaning |
|---|---|
| `id` | Shown in results, so it may not hold a confidential name |
| `type` | See below |
| `status` | `approved`, `draft` or `revoked`. Only `approved` counts |
| `approved_by`, `approved_on` | Who said yes, and when |
| `valid_until` | Last day on which it counts |
| `source` | Where the proof is kept |
| `facts[].wording` | A full sentence that may be used word for word |
| `facts[].about` | Words that name the subject, such as `"invoice errors"`. One of them must stand near the figure in a draft |

## Record types

| Type | Extra fields | Rule for the wording |
|---|---|---|
| `case_study` | `customer.names`, `customer.may_name`, `customer.describe_as` | Says whose result it is, by name or with `describe_as`. With `may_name: false` it never holds the name |
| `rate_card` | none | Holds a price or a term |
| `attestation` | `names`, `says` | Names the attestation. `says` lists true status words, such as `audited` |
| `product_spec` | none | One feature or service level |
| `third_party_stat` | `cite` | Names the source in one of the ways in `cite` |

## Good practice

- Put one fact in one wording. Short facts ground more drafts.
- Keep an old price as its own record with a past `valid_until`. Drafts that still use it are then reported as `EVIDENCE_EXPIRED`, with the new price as the rewrite.
- Two current prices for the same subject and period block everything with `REGISTRY_CONFLICT`.
- List every spelling of a customer in `customer.names`, also short forms.
- Set `may_name: true` only with the customer's written permission, and name that document in `source`.
- Pin the file: `outbound-claim-verifier pin --registry registry.json`. The hash covers the content, not the layout.
- The file holds the names you want to protect. Keep it as secret as they are.
