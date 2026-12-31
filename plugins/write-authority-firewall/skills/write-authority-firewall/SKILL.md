---
name: write-authority-firewall
description: Fail-closed TypeScript gate between AI agents or workflows (n8n, Make, custom runners) and tools that change things, such as payments, ERPs, CRMs, email, databases and access rights. Use when connecting an agent to a tool that writes, sends, pays or deletes, when asked for approval steps, spend limits, rate caps, dry runs, idempotency or an audit trail for agent actions, or to check a proposed tool call against a policy file. Not a network firewall, and not needed for agents that only read.
license: AGPL-3.0-only
---

# Write Authority Firewall

Every tool call that changes something goes through `executeWithFirewall()`. It runs the tool only on a clear yes. Everything else ends in `DENY`, `PENDING_APPROVAL` or `HOLD_FOR_HUMAN_REVIEW`.

## Rules you must not break

1. **Never call the tool another way.** If the firewall says no, do not use the tool's API, a script, a browser or a second agent instead.
2. **Never approve.** Do not run `keygen` or `sign`, call `signApproval()`, open a private key, or ask for one in the chat. Approvers do that on their own computer.
3. **Never edit the policy to get a call through.** Draft policy changes when the user asks for them, show the difference, and let the user save them.
4. **Never reshape a refused call.** No splitting a payment, renaming an action, or picking a new run ID or idempotency key.
5. **Retry only with the exact same proposal.** After an unknown outcome, do not retry at all.

## Set up

Needs Node 20.19 or later. In this skill's folder:

```bash
npm install                 # exact versions, then builds
node examples/demo.mjs      # full run with a pretend payment tool
```

The package is not on npm. `--no-install` stops npx from fetching a stranger's package of the same name.

## Check a proposal (runs nothing)

```bash
npx --no-install write-authority-firewall --policy policy.json --proposal proposal.json --json
```

Exit codes: `0` ALLOW, `2` PENDING_APPROVAL or HOLD_FOR_HUMAN_REVIEW, `1` DENY or any error. This checks the fixed rules only. `not_checked` lists what needs the live gate: caller identity, idempotency, running totals and the preview. **An `ALLOW` here is not permission to call the tool directly.**

## Connect a tool

1. List each action with its tier, resource, arguments and money field. Ask the user for limits and approver roles; do not invent them.
2. Write the policy. Start from `examples/policy.json`; every field is in `references/policy.md`.
3. Write one adapter per tool with `preview()` (reads only) and `execute()`. See `references/integration.md`.
4. Put the tool's credentials only in the process that runs the firewall. If the agent can reach them, the gate can be walked around.
5. Pass `actor_id` and `run_id` from the host's own sign-in and run records, never from the agent.
6. Replace `MemoryStore` before production. It is empty after a restart and covers one process.
7. Try it with `dry_run: true`, then with one refused, one held and one approved call.

## Tiers

| Tier | Example | What happens |
|---|---|---|
| `READ` | list, search | Runs if the policy allows it |
| `DRAFT` | save a draft | Runs if allowed; needs an idempotency key |
| `LOW_RISK_WRITE` | update a contact | Also needs limits and a preview. Approval when an anomaly or amount line is hit |
| `HIGH_RISK_WRITE` | pay, refund, grant a role | Always needs signed approval |
| `DESTRUCTIVE` | delete, drop | Always needs signed approval, and cannot cover all resources with `*` |

The policy sets the tier. An action name such as `delete_x` cannot get a lower tier unless the rule gives a `lower_tier_reason`. A call is refused when its SQL, GraphQL or HTTP method is riskier than its rule. An agent's `declared_tier` can only make things stricter.

## Proposal

```json
{
  "schema_version": 1, "proposal_id": "prop-1001", "run_id": "run-77", "actor_id": "ap-agent",
  "tool": "payments", "action": "create_payment", "resource": { "type": "vendor", "id": "V-204" },
  "args": { "vendor_id": "V-204", "amount": "1250.00", "currency": "USD", "invoice": "INV-881" },
  "idempotency_key": "pay-INV-881"
}
```

Unknown fields are refused. Build the idempotency key from the business event, such as the invoice number, so a repeat run cannot pay twice.

## Approval lifecycle

1. The gate previews the change and returns `PENDING_APPROVAL` with `approval`: payload hash, expiry, approver role, reason codes and the diff, with secrets hidden.
2. Send that request to a person with the role. Say what will change, for whom, how much, and when it expires. Say which fields are listed in `redacted`, because the approver cannot see those values.
3. The approver signs on their own computer: `write-authority-firewall sign --request request.json --key my.key --approver finance-lead --out approval.json`.
4. Send the **same proposal** again with the signed file in `approvals`.
5. The gate previews again. If the data or the policy changed, the approval no longer counts.
6. Each approval works once. A rejection stands until the request expires.

## Read the result

`executed` is `true`, `false` or `"unknown"`, and says whether the tool ran. Check it as well as `status`.

| Status | What to do |
|---|---|
| `EXECUTED` | Report what changed |
| `ALREADY_EXECUTED` | Done earlier. Report the earlier output; do nothing |
| `PREVIEW` | Dry run. Show the diff |
| `PENDING_APPROVAL` | Step 2 above, then wait |
| `DENY` | Stop. Give the reason code and who can change it |
| `HOLD_FOR_HUMAN_REVIEW` | Stop. A person must look |

### Escalation

| Reason | Who, and what they do |
|---|---|
| `OUTCOME_UNKNOWN`, `EARLIER_OUTCOME_UNKNOWN` | Tool owner checks in the tool itself whether the change happened. **Urgent for payments** |
| `RESULT_DIFFERS_FROM_PREVIEW`, `STATE_WRITE_FAILED`, `AUDIT_WRITE_FAILED` | Tool owner. The tool may have run: read `executed` first |
| `STATE_OR_POLICY_CHANGED_SINCE_APPROVAL` | Ask the user, then request a new approval |
| `SPEND_LIMIT_*`, `RATE_LIMIT_*` | Policy owner. Wait for the window or change the limit |
| `NO_MATCHING_RULE`, `ROLE_NOT_ALLOWED`, `ARGUMENT_NOT_ALLOWED`, `TIER_EXCEEDS_RULE`, `POLICY_INVALID` | Policy owner |
| `APPROVAL_SIGNATURE_INVALID`, `APPROVER_UNKNOWN`, `ACTOR_MISMATCH`, `APPROVAL_REPLAYED` | Security owner. Possible misuse: do not try again |
| `AUDIT_UNAVAILABLE`, `STATE_STORE_TIMEOUT`, `INTERNAL_ERROR` | Whoever runs the service |

## Say this plainly

- It guards only the calls sent through it.
- It checks fields, limits and signatures. It cannot tell whether a payment is a good idea.
- The payload check spots common SQL, GraphQL and HTTP writes, not every trick. Give read tools read-only credentials too.
- The audit trail shows edits and gaps. To notice a cut-off end, keep the last hash somewhere else.
- `output` is returned as the tool gave it, without redaction.
- It is a safeguard, not a compliance certificate.
