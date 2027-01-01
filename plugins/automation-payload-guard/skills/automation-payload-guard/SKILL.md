---
name: automation-payload-guard
description: Fail-closed TypeScript check for the data passed between workflow steps, webhooks and agent tool calls. Stops missing, renamed, null, wrongly typed or wrongly summed data instead of letting a run finish green. Use when building or fixing an n8n, Make or custom workflow that hands JSON to another step, when asked for payload validation, data contracts, schema versions, quarantine or dead-letter queues, when a run succeeded but wrote bad data, or to check a payload file against a contract. Not for approving actions or for API type generation.
license: AGPL-3.0-only
---

# Automation Payload Guard

Put the guard between two steps. Only `PASS` carries a payload. Every other result stops the data and says why.

## Rules you must not break

1. **Forward only `payload` from a `PASS`.** Never forward the original input, and never rebuild a payload from `sanitized_preview`.
2. **Never loosen a contract to get a payload through.** No removed field, wider tolerance, later expiry or new coercion rule unless the user asks for that change.
3. **Never fix the data yourself and send it again.** Report the violations. The sender or a person corrects it.
4. **Never invent a contract detail.** Ask the user for the currency, tolerance, identifiers and expiry.
5. **The session's `context` comes from your own login or configuration,** never from the payload.

## Set up

Needs Node 20.19 or later. In this skill's folder:

```bash
npm install               # then builds
node examples/demo.mjs    # pretend data: a pass, a quarantine, a replay
```

The package is not on npm. `--no-install` stops npx from fetching a stranger's package of the same name.

## Check a file

```bash
npx --no-install automation-payload-guard --contract examples/contract.json --payload examples/payload-good.json --json
```

Exit codes: `0` PASS, `1` BLOCKED or any error, `2` HOLD_FOR_HUMAN_REVIEW, `3` QUARANTINED. Use `--payload -` for standard input. Add `--headers`, `--context`, `--receipts <dir>` and `--dlq <file>` when the contract needs them. The payload is printed only with `--emit-payload`. `--help` lists everything.

## Register a contract

Start from `examples/contract.json`, or `examples/contract-webhook.json` for webhooks. All fields are in `references/contracts.md`.

1. Get a real payload that the user says is right. Do not design the contract from a failed one.
2. Write the schema. Name every field that is always present in `required`.
3. Add rules: `identifiers`, `money`, `sums`, and `context_matches` for the tenant.
4. Ask the user to decide `expires_at` and `replay`. Both must be written down, even as `null` and `off`.
5. Check the good payload, then a copy with a renamed key and a `null`. The copy must fail.

```ts
const contract = contractFromJson(parseStrictJson(text));
registry.register(contract).pin('invoice.created', '1.2.0');  // for its workflow_id and step_id
```

A version never changes. For a new shape, register a new version and move the pin with `{ replace: true }`. Unsupported schema keywords and mistyped rule paths are refused, because ignoring them would skip a check.

## Guard a step

```ts
const guard = createGuard({ registry, receipts: new FileReceiptStore('./receipts'), deadLetters: new FileDeadLetterSink('./dlq.jsonl') });
const result = await guard({ workflow_id, step_id, headers, context: { tenant_id }, payload: rawBody });
const payload = unwrapOrThrow(result);   // throws unless PASS, so the step turns red
```

**Pass the raw body text.** Once another tool has parsed it, repeated keys and rounded numbers can no longer be found. n8n, Make and HTTP set-ups are in `references/integration.md`.

## Coercion

Off unless the contract lists the path and the rule. Every change is listed in `coercions`.

| Rule | Does | Refuses |
|---|---|---|
| `trim` | Removes spaces around text | |
| `uppercase` | `usd` to `USD` | |
| `parse_number` | `"12.5"` to `12.5` | `""`, `"NaN"`, `"1,000"`, `"$5"`, `"1e3"`, `"007"`, anything that would be rounded |
| `parse_boolean` | `"true"` to `true` | Everything but `"true"` and `"false"` |

A `null` is never coerced. Currency fields accept only `trim` and `uppercase`. A Zod default or transform that would change data fails with `SCHEMA_CHANGED_PAYLOAD`.

## Read the result

| Status | Main codes | What to do |
|---|---|---|
| `PASS` | | Forward `payload`. Keep `receipt` |
| `QUARANTINED` | `MISSING_FIELD`, `UNKNOWN_FIELD`, `NULL_VALUE`, `TYPE_MISMATCH`, `ENUM_MISMATCH`, `FORMAT_INVALID`, `CONSTRAINT_VIOLATION` | Data does not fit. Read `hint` for renamed keys. Tell the sender |
| | `MONEY_PRECISION`, `MONEY_INVALID`, `MONEY_NEGATIVE`, `SUM_MISMATCH`, `CURRENCY_MISMATCH` | Do not round. The sender corrects it |
| | `IDENTIFIER_EMPTY`, `IDENTIFIER_PLACEHOLDER` | An earlier step lost a value, such as `"undefined"` |
| | `COERCION_REFUSED`, `SCHEMA_CHANGED_PAYLOAD` | See above |
| | `POSSIBLE_RENAME` (`SOFT_WARN`) | Ask the user. `on_soft_warn: "pass"` lets warnings through |
| `BLOCKED` | `UNKNOWN_CONTRACT`, `CONTRACT_PIN_MISMATCH` | Register or pin the right version |
| | `MALFORMED_JSON`, `DUPLICATE_KEY`, `NUMBER_PRECISION_LOSS`, `NON_JSON_VALUE` | The sender's JSON loses data |
| | `MISSING_HEADER`, `MISSING_CONTEXT` | Fix the step's set-up |
| | `CONTEXT_MISMATCH` | **Another tenant's data. Tell the user at once** |
| | `REPLAY_DETECTED` | It passed before. `original_receipt` says when. Usually nothing to do |
| `HOLD_FOR_HUMAN_REVIEW` | `CONTRACT_EXPIRED`, `CONTRACT_NOT_YET_EFFECTIVE` | The owner renews the contract |
| | `IDEMPOTENCY_CONFLICT` | Same event ID, other data. A person decides |
| | `RECEIPT_STORE_MISSING`, `RECEIPT_STORE_ERROR`, `INTERNAL_ERROR` | Whoever runs the guard |

## Quarantine and dead letters

- A rejected result holds the status, violations, `payload_sha256`, a redacted preview and `routing.queue`. It has no `payload` field.
- The dead-letter file gets that same result, never the raw payload. If the user must be able to send it again, store the raw body somewhere protected, under its `payload_sha256`.
- `routing.delivered: false` means that the dead letter was not saved. Report it.
- To send again: the sender corrects the data, then it goes through the guard like any other payload. A rejected payload does not use up its event ID.

## Say this plainly

- It checks shape and arithmetic, not truth. A wrong but well-formed amount passes.
- A replay is blocked even if the step after the guard failed. To retry that step, keep the payload that passed, or have a person release the receipt. To stop a payment from running twice, use `idempotency-ledger-check`.
- Redaction goes by field names, known patterns and the contract's `redact` list. Names in free text can slip through, so list free-text fields there.
- Receipts show accidental changes. They are not signed, so they do not prove who made them.
