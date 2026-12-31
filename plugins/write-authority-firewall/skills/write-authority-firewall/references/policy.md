# Policy file

JSON, checked in full on every call. One mistake makes the whole policy unusable (`POLICY_INVALID`), and no call runs. See `examples/policy.json`.

## Top level

| Field | Meaning |
|---|---|
| `version` | `1` |
| `policy_id` | Your name for it |
| `default` | `DENY` or `HOLD_FOR_HUMAN_REVIEW` when no rule matches. There is no "allow" |
| `actors` | Agent ID → `roles` |
| `approvers` | Person ID → `roles` and `public_key` (printed by `keygen`). Nobody can be both actor and approver, and keys cannot be shared |
| `rules` | At least one. If two rules match a call, it is refused |

## Rule

| Field | Needed | Meaning |
|---|---|---|
| `id`, `tool`, `actions`, `roles` | always | Names in lower case. The actor needs one of the roles |
| `tier` | always | See the tier table in SKILL.md |
| `resource.type`, `resource.ids` | always | Exact IDs, a prefix such as `V-*`, or `*` |
| `resource.id_arg` | advised | Argument that must equal the resource ID. Without it, the adapter must use `call.resource.id` only |
| `allowed_args` | always | Paths of every argument allowed. Anything else is refused |
| `limits.per_run`, `limits.per_actor` | writes | Number of calls, for this rule |
| `amount` | with `spend` | `path`, `unit` (`major` = 12.50, `minor` = 1250), `decimals` (default 2), `currency_path`. Use `"none"` if a field called amount, total, price or sum is not money to limit |
| `spend` | with `amount` | `currency`, `max_per_call_minor`, `max_per_run_minor`, `max_per_actor` (`minor`, `window_seconds`). Rules with the same `pool` share the running totals |
| `approval` | high-risk, destructive, anomalies | `role`, `ttl_seconds` (60 to 604800), `approvals_needed` (default 1), `always`, `above_minor` |
| `anomalies` | optional | Conditions that ask for approval |
| `redact` | optional | Paths hidden in diffs, requests and the audit trail |
| `timeout_ms` | optional | For the preview and for the tool, 15000 by default |
| `lower_tier_reason` | rare | Written reason for a tier below what the action name suggests |

Money limits are whole numbers in the smallest unit: `500000` is 5,000.00 USD.

**Paths:** dots between steps, `*` for one step, a final `**` for everything below. `lines.*.amount` matches the amount on every line, and an `amount.path` like that is added up.

**Anomalies:** `{ "code": "NEW_PAYEE", "path": "vendor_id", "op": "not_in", "value": ["V-1", "V-2"] }`. Operators: `in`, `not_in`, `gt`, `present`. If the value is missing, `in`, `not_in` and `gt` count as an anomaly.

**Always hidden:** fields called password, secret, token, api_key, authorization, cookie, private_key, card_number, pan, cvv, cvc, ssn or pin. Resource IDs are never hidden, so do not use an email address or a card number as an ID. Bank details are not hidden unless you list them; think about whether the approver needs to see them.
