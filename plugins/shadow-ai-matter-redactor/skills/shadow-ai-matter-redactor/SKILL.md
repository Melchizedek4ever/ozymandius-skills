---
name: shadow-ai-matter-redactor
description: Fail-closed check at the point where text leaves for an outside AI service or an outreach draft. Replaces client and party names, matter and docket numbers, fees, tax IDs and your own clause wording with tokens that can be undone locally, and blocks privilege headers and raw attachments. Use before sending a prompt, JSON payload, text file or email draft about a legal matter to an external LLM API, when guarding such a call in TypeScript, or when putting real names back into a reply on this computer. Not for redacting PDF or Word files for court or disclosure.
license: AGPL-3.0-only
---

# Shadow AI Matter Redactor

The last check before text leaves. It gives out `sanitized_payload`, or nothing.

To clean a whole PDF, Word file or scan first, use `privilege-redaction-gate`. It can be plugged in here.

## Rules you must not break

1. **Send only `sanitized_payload` and `sanitized_attachments`.** Never the input, and never after a `BLOCKED`.
2. **Never get a payload through by changing it.** Do not delete a privilege header, reword a name, or split or encode text. Show the user the reason codes.
3. **Never loosen the policy** to get a pass: no removed name, no new `keep` word, no new approver, unless the user asks for that change.
4. **Never sign an override and never read an approver's key.** A person signs, on their own computer.
5. **Rehydrated text stays local.** Never send it to a model, a log, a ticket or another tool. If you are yourself a hosted model, let the command write the file and do not open it.
6. **If you are a hosted model, what you read has already left.** Run the command on the file's path. Do not open the original, and do not ask the user to paste it.

## Set up

Needs Node 20.19 or later. In this skill's folder:

```bash
npm install    # then builds
npx --no-install shadow-ai-matter-redactor --input examples/prompt.txt --json
```

The package is not on npm. `--no-install` stops npx from fetching a stranger's package of the same name.

The user writes the policy. It lists clients, other parties, counsel, number formats, code names and clauses. Copy `examples/matter-policy.json`. All fields are in `references/policy.md`. Without a policy everything is blocked. The policy is as secret as the matter, so the user should fill it in without showing it to you.

## Check a file

```bash
npx --no-install shadow-ai-matter-redactor --input prompt.txt --policy matter-policy.json --run-id matter-7 --audit receipts.jsonl --out safe.txt --json
```

Exit codes: `0` CLEAR or TOKENIZED, `1` BLOCKED, an error or wrong use. Add `--channel outreach` for emails and other drafts. It reads `.txt`, `.md`, `.csv` and `.json`. Any other file counts as a raw attachment.

## Entity classes

| Class | Token | Found by |
|---|---|---|
| `MATTER_ID` | `[MATTER_01]` | Policy list and formats, code names, labels such as "our ref" |
| `CLIENT_NAME` | `[CLIENT_01]` | Policy, labels such as "our client" |
| `COUNTERPARTY` | `[PARTY_A]` | Policy, labels such as "defendant" |
| `COUNSEL_INFO` | `[COUNSEL_01]` | Policy, labels, "Esq.", law firm names, bar numbers |
| `COURT_DOCKET` | `[DOCKET_01]` | Docket and case number formats, labels |
| `TAX_OR_GOV_ID` | `[GOV_ID_01]` | SSN, EIN, VAT, passport, IBAN and account numbers, any number of 7 or more digits |
| `FINANCIAL_AMOUNT` | `[AMOUNT_01]` | Money, percentages, hourly rates, amounts in words, numbers after "fee" or "settle" |
| `CONFIDENTIAL_CLAUSE` | `[CLAUSE_01]` | Six words in a row from a listed clause, sentences in contract wording, `[CLAUSE]…[/CLAUSE]` |
| `CONTACT_INFO` | `[CONTACT_01]` | Email, phone, address, links |
| `UNLISTED_NAME` | `[NAME_01]` | Capitalised words that are not on a list of ordinary words |

The last two are a safety net. JSON field names count too: the value of `client` or `fee` is always replaced.

## Life of a token

1. The same value gets the same token during the whole run. Another spelling gets `.2`: `[CLIENT_01.2]`.
2. The same inputs in the same order always give the same tokens.
3. The map lives in memory, belongs to one `run_id` and is wiped after `vault_minutes` or `close()`. It cannot be printed or saved. `redaction_map_ref` is only its name.
4. A blocked payload leaves nothing in the map.
5. Tokens of this run may come back in a later prompt. Any other token in the input blocks.
6. `outreach` always uses `[REDACTED]`, which cannot be undone.

## Put real values back

The command stores no map. It makes it again from the same input and policy, and checks that this leads to the payload you sent:

```bash
npx --no-install shadow-ai-matter-redactor rehydrate --input prompt.txt --policy matter-policy.json --expect <output_sha256> --reply reply.txt --out final.txt
```

`<output_sha256>` is in the receipt. Exit code `2` means that the reply holds tokens that are unknown or were changed. They stay as they are. A person must look at them, because the model may have made them up.

## Use it in code

```ts
const red = new MatterRedactor({ policy, run_id: 'matter-7', gate, guard });
const r = await red.redact({ payload: { prompt }, attachments });
if (r.risk_level === 'BLOCKED') throw new Error(r.reasons.map((x) => x.code).join());
const reply = await callModel(r.sanitized_payload, r.sanitized_attachments);
const local = red.rehydrate(reply);   // local only; check local.complete
red.close();
```

`gate`, `guard` and `ner` are optional. How to connect `privilege-redaction-gate`, `automation-payload-guard` and a local name finder is in `references/integration.md`.

## Read the result

| `risk_level` | Meaning |
|---|---|
| `CLEAR` | Nothing was found |
| `TOKENIZED` | Values were replaced, or a signed override was used |
| `BLOCKED` | `sanitized_payload` is `null`. See `reasons` |

| Reason | What to do |
|---|---|
| `PRIVILEGE_MARKER` | The text says it is privileged, work product or settlement talk. Ask the user whether it may leave at all |
| `RAW_ATTACHMENT` | Connect `privilege-redaction-gate`, or send text |
| `POLICY_MISSING`, `POLICY_INVALID` | The user completes the policy |
| `TERM_REMAINS`, `RESIDUAL_MATCH`, `SENSITIVE_KEY` | A listed name is hidden in a word, split over fields, or in a field name. The user rewrites that part |
| `ENCODED_CONTENT`, `MIXED_ALPHABETS` | Something in it cannot be read safely. Send plain text |
| `EXISTING_TOKENS` | Tokens from another run. Start from the original |
| `UNLISTED_NAME` | The policy blocks unknown names. The user adds the name to the right list |
| `GATE_NOT_PASSED`, `GUARD_NOT_PASSED`, `NER_FAILED` | The connected tool refused or failed |
| `OVERRIDE_INVALID` | Expired, changed, or signed for another payload, run, channel or policy |
| `INPUT_INVALID`, `INPUT_TOO_LARGE` | Not plain JSON or text, or more than 200,000 characters |
| `VAULT_UNAVAILABLE` | The run is over. Start a new one |
| `INTERNAL_ERROR` | Stop, and tell the user |

## Overrides

Only `PRIVILEGE_MARKER` and `RAW_ATTACHMENT` can be overridden, and only by an approver in the policy.

1. Run with a fixed `--run-id` and `--request-out request.json`.
2. The approver signs on their own computer: `shadow-ai-matter-redactor sign --request request.json --key <their key> --approver <id> --hours 2 --reason "..." --out override.json`. `keygen` makes their key.
3. Run again with the same `--run-id` and `--override override.json`.

The signature fits one payload, run, channel and policy. Names and numbers are still replaced. A released attachment leaves as it is. The receipt names the approver.

## Say this plainly

- It lowers risk and does not remove it. A person should read the result before sensitive matters leave.
- **A name that is in lower case and not on a list can slip through.** So can names in scripts without capital letters, such as Chinese or Arabic. Complete lists are the best protection.
- It hides names and numbers, not the story. Unusual facts can still give away who a matter is about.
- The heuristics are made for English. They also replace harmless words, such as cities. Add those to `keep`.
- A token stands for a value, so a model cannot calculate with amounts.
- It checks only what is sent through it. It cannot see what people paste into a chat on their own.
- Receipts hold counts, codes and hashes. They are not signed, and a hash of a short text can be guessed, so keep them inside.
- Whether sending a text waives privilege is a question for a lawyer.
