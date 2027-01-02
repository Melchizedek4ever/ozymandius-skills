# Working in this repository

Public repository of agent skills. Keep personal details, tokens and client names out of every file.

## Layout

- A skill lives in `plugins/<name>/skills/<name>/` with `SKILL.md`, `README.md` and `assets/logo.svg` + `logo.png` (512 x 512).
- Its plugin folder holds `.claude-plugin/plugin.json`, `.claude-plugin/icon.png` (same as the logo), `README.md`, `LICENSE` and `screenshots/` (1920 x 1200).
- The two READMEs are the same apart from the licence link.
- A new skill also goes in `.claude-plugin/marketplace.json` and both tables of the root `README.md` (skills and test commands).

## Conventions

- Licence: AGPL-3.0-only.
- SKILL.md: what it does, rules not to break, set-up, use, how to read results, then limits under "Say this plainly". Short, plain sentences. Long tables go in `references/`.
- TypeScript skills: Node 20.19+, strict, Zod, `node --test` on the built files, `"private": true`, build in `prepare`. None are on npm, so commands use `npx --no-install`.
- Fail closed: any doubt ends in a block or a hold, and the command exits non-zero.

## Checks

GitHub Actions does not run for this account, and that will not change soon. Do not add or edit workflows, re-run checks or wait for them. A red check on a pull request says nothing about the code.
Run the test commands from the root `README.md` locally instead, and put the results in the pull request.

## Related skills

- `automation-payload-guard`: is the data right?
- `write-authority-firewall`: may this action run?
- `idempotency-ledger-check`: did it already run?
- `privilege-redaction-gate`: is this file safe for an AI to read?
- `shadow-ai-matter-redactor`: may this prompt or draft leave? It takes the gate and the payload guard as hooks. Its `src/lexicon.ts` started as a copy of the gate's.
- `outbound-claim-verifier`: is what this draft says true and allowed? It takes the gate and the matter redactor as hooks, and `guardedSender()` is an adapter for the firewall. Its last test runs against those three skills, and is skipped if they are not built.
- `rail-reconciler-skill`: do two payment files agree? Its `receipt.json` is evidence for `dealroom-packet-skill`, which is on Agensi but not in this repository.

## Agensi

`scripts/build_zips.sh` makes the upload files in `dist/`: one top folder per zip, without `node_modules` or `dist`.
- Uploads take text files only, at most 100 files and 5 MB. Leave out `assets/logo.png` and upload the logo and screenshots separately.
- Free skills need Creator Mode but no payout method. Each listing passes a security scan, then a review by a person.
- An agent can submit through the connector at `https://mcp.agensi.io/mcp/auth` (`creator_status`, `submit_skill`, `update_skill`, `upload_skill_media`). `submit_skill` shows a preview first. Submit only after the owner approves it.
- Listing text cannot link to other websites. Summary: at most 300 characters. Tags: at most 10.
