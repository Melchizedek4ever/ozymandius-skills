---
name: privilege-redaction-gate
description: Local gate that replaces client identifiers in legal text, Word, PDF and image files with tokens such as [CLIENT_01] before an AI reads them, or holds the file for a person. Use before summarising, drafting from, translating or analysing intake forms, client emails, pleadings, contracts or case files that may hold privileged or personal details, when asked to anonymise or pseudonymise a legal document for an AI, or to put real names back into an AI reply. Not for producing a redacted PDF or Word file to file or serve.
license: AGPL-3.0-only
---

# Privilege Redaction Gate

The script reads the file on this computer. You read only its output. That is the whole point, so the first rule matters most.

## Rules you must not break

1. **Never open the original.** No reading, previewing, searching, converting or attaching it, and no reading of `--review-out` files, vault files, rules files or OCR text files. If the user already pasted the text into the chat, say it has already reached the AI provider, and offer the gate for the next document.
2. **Only status `PASS` lets you continue.** On `HOLD_FOR_HUMAN_REVIEW` or `FAIL`, stop and report the reason codes. Do not work from part of the document.
3. **Never look for a way round a hold.** Do not switch from strict to balanced, add names to `keep`, write OCR text yourself, or edit the file. Those are the user's decisions.
4. **Do not repeat a file name that contains a person's name** in work that leaves this computer.
5. **Do not rehydrate into the chat.** Always use `--out`, and do not open the result.

## Set up once

Needs Node 20.19 or later. In this skill's folder:

```bash
npm install   # installs exact package versions and builds the command
```

The package is not published on npm, so run it from this folder, with absolute paths to the user's files. `--no-install` stops npx from ever fetching a stranger's package of the same name.

## Run the gate

```bash
npx --no-install privilege-redaction-gate --input /path/file.docx --mode strict --json-receipt \
  --rules /path/rules.json --vault /path/matter.vault --out /path/file.redacted.txt
```

- **stdout** is the receipt. The redacted text goes only to `--out`, and only on `PASS`.
- **Exit codes:** `0` PASS, `2` HOLD_FOR_HUMAN_REVIEW, `1` FAIL or wrong usage.
- **`--vault`** needs `PRG_VAULT_PASSPHRASE` (12+ characters). Ask the user to set it in their own terminal; never ask for it in the chat. Reuse one vault per matter so `[CLIENT_01]` stays the same person in every file. Without a vault the tokens cannot be reversed.
- An existing `--out` file is refused, so an old result is never mistaken for the new one.

Read the receipt first. If `status` is `PASS`, read the `--out` file and do the task with it. Keep every token exactly as written, brackets included.

### Modes

| | strict (default) | balanced |
|---|---|---|
| A capitalised word it cannot explain | Holds the file when it finds one | Replaces it with a token and goes on |
| Names in case citations | Replaced | Kept, so *Smith v. Jones, 512 F.3d 1187* stays readable |
| Passing score | 0.95 | 0.80 |

Use strict unless the user chooses balanced.

### Ask for the names

Names are the hard part. Before the first run on a matter, ask the user to make a rules file in their own editor, starting from `examples/rules.json`. They should not send you the names. Format: `references/rules-and-hooks.md`.

## Put the real values back

```bash
npx --no-install privilege-redaction-gate rehydrate --input /path/reply.txt --vault /path/matter.vault --out /path/reply.final.txt
```

Exit code `2` means some tokens were unknown or altered, for example `Client_01` instead of `[CLIENT_01]`. Fix the tokens in the reply and run it again with a new `--out` name.

## Receipt

`doc_sha256`, `status`, `mode`, `input_kind`, `confidence_score`, `confidence_threshold`, `block_on_uncertainty`, `reasons`, `metadata_stripped`, `metadata_removed`, `entity_counts_by_type`, `unique_entities_by_type`, `detector_versions`, `rules_loaded`. It has counts, codes and hashes only, never a value from the document. `block_on_uncertainty` is a result, not a setting: it is true whenever the text was blocked.

`doc_sha256` identifies the exact file. Anyone holding the same file can match it, so treat receipts as internal records.

## When it holds or fails

| Reason | What to tell the user |
|---|---|
| `possible_unlisted_name` | It found words that may be names. Rerun with `--review-out <file>`, open that file themselves, then add real names to `names` and harmless words to `keep` |
| `label_without_value` | A label such as "SSN:" is followed by something it could not read as a number. Check that line |
| `image_without_ocr`, `page_without_text` | There is a picture or scanned page. A person or a local OCR tool must supply its text with `--ocr-text` |
| `unread_content` | The file has an embedded file, chart, macro, stamp or special form that was not read. Remove it or export that part to text |
| `unreadable_text` | The text is garbled or encoded. Export the file again |
| `existing_tokens` | The file already contains text like `[CLIENT_01]`. Start from the original |
| `password_protected` | Save a copy without the password |
| `ner_failed`, `ocr_failed` | The local helper crashed or gave a bad answer |
| `metadata_strip_failed`, `residual_match`, `low_confidence`, `no_text` | A person must look at the file |
| `corrupt_file`, `unsupported_file`, `too_large`, `internal_error` | `FAIL`. Use .txt, .md, .docx, .pdf, .jpg or .png, and export the file again if it is damaged |

**Escalation:** give the user the reason codes and the counts, name the one next step, and wait. If the same file holds twice, suggest the responsible lawyer reviews it by hand.

## Say this plainly

- It can miss things. A name at the start of a sentence, in lower case, or that is also an ordinary word ("Grace", "May") may stay in. The rules file, or a local name-recognition tool with `--ner-cmd`, closes most of that gap.
- `confidence_score` is a rule-based score, not a measured accuracy.
- Tokens hide identity, not facts. An unusual story can still point to one person. Ordinary dates and money amounts stay in.
- The output is plain text. It does not make a redacted Word or PDF file, and text hidden under a black box in a PDF is read like any other text.
- It is a safeguard, not legal advice, and does not by itself preserve privilege or meet a court or bar rule.
