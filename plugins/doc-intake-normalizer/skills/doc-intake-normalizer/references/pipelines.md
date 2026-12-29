# Handoff contract and pipeline wiring

## Contents

- One document: what the next step reads
- A batch: the report for `ap-anomaly-screen`
- What each finance skill can use
- Wiring that suits any runner
- n8n
- Make

## One document: what the next step reads

Route on `handoff.next_step`, never on `confidence`.

| Field | Promise |
|---|---|
| `status` | `ready`, `incomplete`, `invalid`, `duplicate` or `escalate` |
| `handoff.proceed` | `true` only when `status` is `ready` |
| `handoff.blocked_by` | Every code that stops it |
| `handoff.resume_key` | Same as `source_hash`. Pair it with your own `doc_id` to find a paused document |
| `handoff.share_restrictions` | Mask or remove this kind of data before it reaches another AI, search or outside tool |
| `normalized_doc` | Follows `invoice-schema.json`. Amounts are exact decimal strings, never floats |

Use only `normalized_doc` for data. Treat `null` and `"UNREADABLE"` as stops in any field you need.

## A batch: the report for `ap-anomaly-screen`

The `handoff` command joins checked documents into one report in the shape of `finance-intake-validator`, with `workflow_type` set to `ap_expense`. `ap-anomaly-screen` checks that report again itself before using it, so no step in between is needed.

It needs `entity.name`, `entity.jurisdiction`, and `period` with `start`, `end` and `currency` in the context file. Without them it returns `incomplete` and asks.

| Document | Becomes |
|---|---|
| Invoice | One line. `reference` is the printed number, `amount` is the total including tax |
| Receipt | One line of type `expense` |
| Credit note | One line with a negative amount. If it was printed as positive, a `CREDIT_SIGN_SET` warning says so |
| Purchase order | Listed in `documents_referenced`. It is not owed, so it is not a line |

- Documents that are not `ready`, and second copies in the same batch, go to `held_out` with the reason.
- A cleared bank change or hidden instruction becomes the trigger `potential_fraud`. That is the suite's name for "a controller decides", not a finding. A cleared client matter becomes `confidential_client_data`.
- With any trigger the batch is `escalate`, so `ap-anomaly-screen` asks for its own `--cleared-by`. This second stop is deliberate.
- An unanswered sensitivity flag stays `null`. It never becomes `false`.
- `created_by`, `approved_by` and `account` are not on the document, so checks that need them are listed as not run.

```
python3 scripts/screen_ap.py intake.json --out findings.json      # from the ap-anomaly-screen folder
```

## What each finance skill can use

| Skill | How it uses this output |
|---|---|
| `ap-anomaly-screen` | Reads `intake.json` directly |
| `finance-suite-router` | Takes `intake.json` with `--intake`, as the `ap_expense` report |
| `finance-intake-validator` | Optional. Takes the `normalized_payload` object, saved to its own file, for its extra period and link warnings |
| `close-variance-explainer` | Not directly. It needs account balances, which no invoice holds. Pass it the `ap-anomaly-screen` result with `--ap` |

## Wiring that suits any runner

```
trigger -> OCR or PDF text -> scan -> AI extraction -> check -> route on next_step
                               |                          |
                               +-- human_review --+-------+
                                                  v
                              save state, ask a person, pause
                                                  v
                      resume: check again with the answer or --clear
```

1. Run `scan` before the first AI step. Send only the masked file onward.
2. Save the document, extraction and report in your own storage before you pause. Send the approver a link to it, not the document.
3. **The approval message** shows `doc_id`, the codes, line numbers and mismatched figures. Take the approver's name from their login, not from a text box.
4. **After an approval, run `check` again.** Do not switch the old report to approved: the file or rules may have changed.
5. Post the record and insert `idempotency_hash` in one transaction, under a unique constraint. If the insert is refused, it is a duplicate: stop without an error.

`check` accepts `-` for standard input, with the document text in `source_text`. Exit code 1 is a normal answer, not a crash. If your runner stops on it, add `--exit-zero` and route on `next_step`.

## n8n

- From version 2.0 the Execute Command node is off by default, because it can run anything on the server. Either have the owner of a self-hosted server turn it on, or put the script behind a small private web service and use the HTTP Request node.
- Never build a shell command from document text, file names or email subjects. Send them as a file, standard input or request body.
- Use a Switch node on `handoff.next_step`:

| Branch | Nodes |
|---|---|
| `handoff` | Post the record and the key together |
| `ask_and_recheck`, `fix_and_recheck` | Send the questions, then a Wait node that resumes on a form or webhook, then `check` again |
| `human_review` | Send the codes to the reviewer, then a Wait node that resumes on a webhook. Set a time limit, and treat no answer as no |
| `stop_duplicate` | Log it and end |

- Put the resume link only in the message to the reviewer. Anyone who has it can continue the run.

## Make

- The Sleep module is only for short pauses, so do not use it to wait for a person. Use two scenarios.
- **Scenario 1:** runs to `check`. For anything but `handoff`, it saves the state in a data store under `resume_key` and your `doc_id`, asks the reviewer, and ends.
- **Scenario 2:** starts from a webhook when the reviewer answers. It loads the state, runs `check` again, then posts.
- Host the script behind a private web service and call it with the HTTP module.
- A data store record keyed by `idempotency_hash` stops most repeats. Two runs at the same moment can still both pass, so turn on sequential processing or use a database with a unique constraint.
