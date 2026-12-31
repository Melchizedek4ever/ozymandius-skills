---
name: idempotency-ledger-check
description: Fail-closed TypeScript ledger that stops payments, emails, invoices and other changes from happening twice when a call is retried, a webhook is replayed or an agent loops. Use when an agent or workflow (n8n, Make, custom runner) repeats actions that change something, when asked for idempotency keys, deduplication, leases, fencing tokens or safe retries, to check whether a proposed action already ran, or to add cached receipts to write-authority-firewall. Not for caching reads.
license: AGPL-3.0-only
---

# Idempotency Ledger Check

Ask the ledger before every action that changes something. Only `EXECUTE`, with the lease that comes with it, lets the action run. A repeat gets the saved receipt. Every doubt ends in a hold.

## Rules you must not break

1. **Run only on `EXECUTE` with a lease.** A plain check (`peek`, or the command without `acquire`) is never permission.
2. **Never go round a hold or a conflict.** No new business key, no changed field, no other ledger, no deleted record, no direct call to the service.
3. **`UNKNOWN` unless certain.** Report a failure as `RETRYABLE` or `TERMINAL` only when it is certain that nothing happened. A timeout or a dropped connection is never certain.
4. **Never run `resolve`.** A person does that, after looking in the service itself.
5. **`REPLAY` means done earlier.** Report the saved receipt. Do not say you did it now.

## Set up

Needs Node 20.19 or later. In this skill's folder:

```bash
npm install               # exact versions, then builds
node examples/demo.mjs    # pretend payments: a replay, a conflict, a dropped connection
```

The package is not on npm. `--no-install` stops npx from fetching a stranger's package of the same name.

## Check from the command line

```bash
npx --no-install idempotency-ledger-check init --ledger ./ledger      # once
npx --no-install idempotency-ledger-check --proposal proposal.json --profile profile.json --ledger ./ledger --json
```

Exit codes: `0` go on, `3` REPLAY, `2` HOLD_FOR_HUMAN_REVIEW, `1` CONFLICT_DENIED or an error. A missing ledger is a hold: a mistyped path must not look like an empty ledger.

A runner that can only start commands uses `acquire`, runs the action if the exit code is 0, then `commit` or `fail`. See `references/integration.md`.

## How the key is made

Two hashes do different jobs:

| Hash | Question | Made from |
|---|---|---|
| Key | Is this the same action? | `tenant_id`, `actor_id`, `action_type`, `target_resource` and the identity below |
| Request hash | With the same details? | The tenant, action, resource and the whole cleaned payload |

Identity, in this order:

1. `key_fields` in the profile, such as `["invoice"]`. **Best choice for money.**
2. `business_key` in the request, such as the webhook's event ID.
3. Neither: the whole payload. The result then warns `WHOLE_PAYLOAD_KEY`: a changed amount looks like a new action, so conflicts cannot be found, and two equal actions meant separately count as one.

Cleaning, before hashing:

- Object keys are sorted. List order is kept.
- Listed money fields become whole numbers in the smallest unit: `"1250.00"`, `1250` and `"1250.0"` are equal. Currency codes become capitals. Other numbers and text stay as they are.
- Top-level `timestamp`, `nonce`, `request_id`, `trace_id`, `correlation_id`, `attempt`, `retry_count`, `sent_at` and `received_at` are left out, plus your `volatile_fields`. The result lists them in `left_out`. If one of them matters, set `drop_common_volatile: false`.
- Accents typed in two ways are made equal. Spaces around key fields are ignored.

`actor_id` is part of the key, so two agents paying one invoice are two actions. **Set `scope: "tenant"` when any agent may do the job only once.**

Ask the user which fields name the action. Do not guess for money. Changing the key rules later makes old records invisible, so old actions could run again.

## States

| From | To | When |
|---|---|---|
| nothing | `IN_FLIGHT` | First claim. Fence 1 |
| `IN_FLIGHT` | `COMPLETED` | `commitResult()`. Final |
| `IN_FLIGHT` | `FAILED_RETRYABLE` | Certain that nothing happened, may try again |
| `IN_FLIGHT` | `FAILED_TERMINAL` | Certain that nothing happened, must not try again |
| `IN_FLIGHT` | `IN_FLIGHT`, marked unknown | Timeout or unclear error |
| `FAILED_RETRYABLE` | `IN_FLIGHT` | New try within `max_attempts`. Fence + 1 |
| `IN_FLIGHT`, lease ended | `IN_FLIGHT` | Takeover, if the profile allows it. Fence + 1 |

## Lease recovery

A lease that ended does **not** mean nothing happened: the run may have paid and then crashed. `on_expired_lease` decides:

| Setting | What happens | Use when |
|---|---|---|
| `HOLD` (default) | A person looks | You cannot ask the service |
| `VERIFY` | Your `probe` asks the service. Done: replay. Not done: run. Unsure: hold | The service can be searched by key or reference |
| `TAKEOVER` | Runs again with the same key | Only if the service itself refuses a second call with that key. Needs `downstream_idempotent: true` |

A takeover waits `takeover_grace_ms` past the lease and raises the fence. An old run that wakes up later cannot save its result (`STALE_FENCE`), but the ledger cannot stop a call it has already sent. Pass `key` to the service as its idempotency key, and `fence` if it can refuse lower numbers.

## Read the result

| Status | Reason | What to do |
|---|---|---|
| `EXECUTE` | `FIRST_ATTEMPT`, `RETRY`, `LEASE_TAKEN_OVER` | Run once, then commit |
| `REPLAY` | `ALREADY_COMPLETED`, `CONFIRMED_BY_SERVICE` | Use `receipt` |
| `CONFLICT_DENIED` | `PAYLOAD_CONFLICT` | Same action, other details. The ledger keeps a hash, not the old details, so do not guess them. Ask the user to compare with the first request |
| | `EARLIER_ATTEMPT_REFUSED` | It failed for good. Ask the user |
| `HOLD_FOR_HUMAN_REVIEW` | `LEASE_HELD_BY_ANOTHER_RUN` | Another run is busy. Check again after the lease |
| | `EARLIER_OUTCOME_UNKNOWN`, `OUTCOME_UNKNOWN` | A person checks the service, then runs `resolve`. **Urgent for payments** |
| | `DONE_BUT_NOT_RECORDED` | It **did** happen. Save the receipt by hand |
| | `RETRY_BUDGET_USED`, `RETRY_TOO_SOON` | Stop, or wait |
| | `STORAGE_ERROR`, `LEDGER_NOT_FOUND`, `LEDGER_RECORD_INVALID` | Whoever runs the ledger |
| | `REQUEST_INVALID`, `KEY_FIELD_MISSING`, `MONEY_FIELD_INVALID`, `TWO_KEY_SOURCES` and similar | Fix the request or the profile |

## Say this plainly

- It protects only actions that go through it, and only while its records exist. Never delete a record that could still be replayed.
- No ledger alone can promise "exactly once" for an outside service. It stops known repeats and holds the unclear ones.
- Receipts are stored as given. Leave out card numbers, passwords and personal details.
- All machines need roughly correct clocks. The grace time covers small differences.
