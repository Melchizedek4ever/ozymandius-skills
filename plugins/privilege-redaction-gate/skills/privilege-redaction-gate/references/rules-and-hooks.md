# Rules file, name recognition and OCR

## Rules file

JSON, every key optional. The person fills it in, not the AI. Unknown keys and blank entries stop the run. It uses the same layout as the `legal-document-redaction` skill, so one file can serve both.

| Key | Meaning |
|---|---|
| `names` | A string, or `{ "name", "aliases": [], "role": "client"/"counsel"/"party"/"other", "kind": "person"/"company" }`. `role` picks the token type |
| `matter_codes` | Your file number layout, with `#` for each digit: `"HL-####-###"` |
| `keywords`, `extra` | Any other words to replace, such as a project name |
| `keep` | Words that are safe to leave in |
| `mode`, `as`, `minor` | Accepted for old files and ignored: this gate always replaces the full name |
| `redact_ids`, `keep_ids` | Must be empty. They refer to the other skill's scan results |

Check a file without running the gate (needs Python 3.10+ and Pydantic 2): `python3 python/validate_rules.py rules.json`. A test proves this check and the TypeScript one agree.

## Local name recognition: `--ner-cmd`

Any program on this computer. It gets the document text on stdin and prints JSON:

```json
[{ "text": "zyndra okonjeli", "type": "PERSON", "confidence": 0.9 }]
```

Types: `CLIENT`, `COUNSEL`, `PARTY`, `PERSON`, `ORG`, `ADDRESS`, `MATTER`, `CUSTOM`. Every `text` must appear in the document. A crash, a timeout after 2 minutes or a bad answer holds the file.

The program receives the **raw text**, so it must run offline. The gate cannot check that. Never point it at a cloud service. The command is split at spaces and is not run through a shell.

## Pictures and scans: `--ocr-text`

A text file with everything read from the pictures. The person supplying it vouches that it covers every picture; write `no text` if they checked and there is none. It is redacted like the rest.

## From TypeScript

```ts
import { PrivilegeGate } from 'privilege-redaction-gate';

const gate = new PrivilegeGate({ mode: 'strict', rules, ner, ocr }); // hooks are your own local functions
const { status, text, receipt } = await gate.process(bytes);         // text is null unless status is PASS
const final = gate.vault.rehydrate(reply).text;
gate.vault.destroy();
```

`ner(text)` returns the list above. `ocr({ kind, page, bytes })` returns the text, `''` for a picture with none, or `null` if it was not read. `result.review` holds real words from the document, so never log it or show it to an AI. The vault throws if anything tries to turn it into JSON.

The same bytes in one `PrivilegeGate` always give the same result, without new tokens.
