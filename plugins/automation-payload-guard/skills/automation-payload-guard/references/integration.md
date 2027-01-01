# Connecting the guard

In your own Node project, run `npm install /path/to/automation-payload-guard` after building the skill folder once.

## n8n

Self-hosted only: n8n Cloud does not allow your own packages. Install the package where n8n runs and allow it with `NODE_FUNCTION_ALLOW_EXTERNAL=automation-payload-guard`.

1. In the Webhook node, turn on **Raw Body**, so that the guard sees the original text.
2. Add a Code node after it that calls the guard and ends with `unwrapOrThrow(result)`.
3. On that node, do not choose a "Continue" setting for errors, unless the error output leads to your quarantine branch.

## Make, n8n Cloud and other hosted tools

Run the guard behind a small HTTP service of your own. Answer 200 with `payload` only on `PASS`, and 422 with the result otherwise. In Make, turn on the HTTP module's option to treat 4xx and 5xx answers as errors. The service needs a login of its own.

## Runners that start commands

```bash
set -euo pipefail
automation-payload-guard --contract contract.json --payload body.json --receipts ./receipts --dlq ./dlq.jsonl --json --emit-payload > result.json
```

Go on only if the exit code is 0. Read `payload` from `result.json`, not from `body.json`.

## Agent tool calls

Guard the arguments before the call and the tool's answer after it, as two steps with their own contracts. To decide whether an action is allowed at all, use `write-authority-firewall`.

## Your own stores

`ReceiptStore` needs `claim(key, receipt)`, which must be atomic: `null` for the first caller, the stored receipt for everyone else. In Redis, use `SET key value NX`. Let it throw when unsure: the guard then holds. Receipts are kept until you delete them, and a deleted one allows its replay.

`FileReceiptStore` needs a disk with hard links. It works between processes on one machine.

`DeadLetterSink` needs `send(result)`.
