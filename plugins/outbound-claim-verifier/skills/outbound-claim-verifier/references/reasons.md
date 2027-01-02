# Reason codes

## Claims

| Code | Meaning | What helps |
|---|---|---|
| `NO_EVIDENCE` | Nothing in the registry is about this | Take it out, or the user adds evidence |
| `NOT_IN_EVIDENCE` | A customer or product sentence holds words that no fact has | Use the approved sentence |
| `FIGURE_DIFFERS` | The subject is known, the figure is another | Use the approved figure |
| `TERMS_DIFFER` | Same number, other unit, currency or period | Write the full term, such as "per month" |
| `WRONG_SUBJECT` | The figure exists, but for something else | Use the approved sentence |
| `NOT_ATTRIBUTED` | The sentence does not say whose figure it is | Name the approved customer or the source |
| `OPPOSITE_DIRECTION` | "Increased" where the evidence says "cut", or the other way round | Use the approved sentence |
| `STRONGER_THAN_EVIDENCE` | "Over", "every", "always", "you will" and the like | Take the word out |
| `STATUS_WORD_NOT_APPROVED` | For example "certified" where only "audited" is proven | Use the approved status |
| `EVIDENCE_EXPIRED` | The evidence is past `valid_until` | Use the current record |
| `EVIDENCE_NOT_APPROVED` | The record is a draft, revoked, or approved from a later day | Ask the user |
| `STALE_DATE` | A deadline that has passed, or an old date without evidence | Correct the date |
| `UNKNOWN_NAME` | A name that nobody listed | Take it out, or the user puts it on the right list |
| `ABSOLUTE_GUARANTEE` | A prohibited phrase | Take it out |
| `NAME_NOT_PERMITTED` | A customer who gave no permission. The name is not repeated | Use the description in the rewrite |
| `CONFIDENTIAL_NAME` | A name that may never leave | Take it out |

## Issues

Every issue blocks.

| Code | Meaning |
|---|---|
| `REGISTRY_MISSING`, `REGISTRY_INVALID`, `REGISTRY_EXPIRED` | No usable evidence. `detail` names the field or record |
| `REGISTRY_PIN_MISMATCH` | Not the registry that was pinned |
| `REGISTRY_CONFLICT` | Two current prices for the same thing |
| `DRAFT_INVALID`, `DRAFT_EMPTY` | The draft does not fit the format, has no text, or has a sentence of more than 5,000 characters |
| `LANGUAGE_NOT_SUPPORTED` | Not English |
| `HTML_NOT_PLAIN` | Scripts, styles, comments or broken tags. Check the text version |
| `MIXED_ALPHABETS` | A word mixes alphabets, which can hide a name |
| `PLACEHOLDER_LEFT` | `{{first_name}}`, `[Name]`, `XX%`, TODO |
| `MATTER_TOKEN` | A redaction token or an internal number |
| `PERSONAL_DATA` | An address, phone, card, IBAN or ID number that is not the sender's |
| `OPT_OUT_MISSING`, `OPT_OUT_INVALID` | No way to opt out, or one that does not work |
| `POSTAL_ADDRESS_MISSING` | Cold email without the sender's address |
| `SENDER_NOT_APPROVED`, `RECIPIENT_OPTED_OUT` | `from` or `Reply-To` is not yours, or the recipient is in `suppressed` |
| `PRIVILEGE_GATE_HIT`, `MATTER_REDACTOR_HIT` | The connected tool found a matter detail or refused |
| `HOOK_FAILED` | The connected tool failed |
| `INTERNAL_ERROR` | Stop, and tell the user |
