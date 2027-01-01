# Contract fields

A contract is one JSON file. Unknown fields are refused.

| Field | Needed | Meaning |
|---|---|---|
| `contract_id`, `contract_version` | yes | Version is `MAJOR.MINOR.PATCH` |
| `workflow_id`, `step_id` | yes | The step that receives the payload |
| `expires_at` | yes | Date-time with offset, or `null` for never |
| `effective_from` | no | Held before this time |
| `replay` | yes | `{"mode":"off"}`, `{"mode":"payload_hash"}` or `{"mode":"idempotency_header","header":"X-Event-Id"}` |
| `schema` | yes | See below |
| `required_headers` | no | Missing, empty or repeated blocks the payload |
| `rules` | no | See below |
| `coercions` | no | `[{"path":"/id","rule":"trim"}]`, applied in order |
| `redact` | no | Paths hidden in previews, with everything under them |
| `on_soft_warn` | no | `quarantine` (default) or `pass` |
| `dlq` | no | Queue name, default `dead-letter`. Holds go to `human-review` |

Use `payload_hash` only if two equal payloads can never both be meant. Otherwise use the sender's event ID.

Paths start with `/`. `*` stands for every list element: `/line_items/*/amount`.

## Schema

A part of JSON Schema. Anything else is refused.

| Type | Keywords |
|---|---|
| `object` | `properties`, `required`, `additionalProperties` |
| `array` | `items` (needed), `minItems`, `maxItems` |
| `string` | `minLength`, `maxLength`, `pattern`, `format` |
| `number`, `integer` | `minimum`, `maximum` |
| `boolean`, `null` | |

All types take `enum` or `const`. Use `["string", "null"]` to allow null.

**Two differences from standard JSON Schema.** `additionalProperties` is `false` unless you set it, so renamed keys are found. `format` is always checked: `date`, `date-time` (offset needed), `uuid`, `email`, `uri`, `decimal`, `currency`.

## Rules

| Rule | Checks |
|---|---|
| `identifiers` | Not blank, and not `undefined`, `null`, `NaN`, `[object Object]` or an unfilled `{{ }}` |
| `money` | Plain decimal, with no more places than the currency has (JPY 0, USD 2, KWD 3). Set `currency` or `currency_path`. `allow_negative` and `optional` are `false` by default |
| `sums` | `items` + `plus` - `minus` = `total`, within `tolerance` (default `"0"`). With `item_currency_path` and `currency_path`, all currencies must match. `severity` can be `SOFT_WARN` |
| `context_matches` | The field equals `context_key` from the session |

Every path in a rule must be present in the payload, or it fails, except for `money` with `optional: true`. Leave a field out of the rules if it can be absent.

Send money as strings. A number also works if it has at most 15 digits. Amounts are added as whole numbers, never as floats.

## With a Zod schema

```ts
defineContract({ contract_id: 'a', contract_version: '1.0.0', workflow_id: 'w', step_id: 's', expires_at: null, replay: { mode: 'off' } },
  z.object({ id: z.string() }).strict());
```

Zod 3.25.76 or later, or Zod 4. Use `.strict()`. Rule and `redact` paths cannot be checked for typing mistakes here, so test them. Your own error messages appear in the result, so keep payload values out of them.
