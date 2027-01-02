---
name: outbound-claim-verifier
description: Fail-closed check of outbound copy before it is sent or published. Splits a cold email, sales email, proposal, landing page or pitch into single claims and checks each one against a pinned registry of approved case studies, rate cards, attestations and product facts. Catches made-up figures, unapproved client names, old prices, compliance claims without proof, absolute guarantees, missing opt-out and leaked personal or matter data. Use before an agent or person sends outbound copy, when asked to fact-check or approve a draft, or when putting a claims gate in front of an email tool in TypeScript. Not for spelling, tone or deliverability.
license: AGPL-3.0-only
---

# Outbound Claim Verifier

Every claim in a draft is either in the approved evidence, or the draft does not go out.

## Rules you must not break

1. **Send only after `APPROVED`**, and only the exact draft that was checked. One changed character needs a new check.
2. **Never add, edit or renew evidence** to get a pass. Evidence comes from the user, with a source and an approver. Show the user what is missing.
3. **Never reword a claim to slip past the check**: no spelled-out figure, no hint at a client, no softer synonym. Use `suggested_rewrite`, take the sentence out, or ask the user for evidence.
4. **Never pass a name in `recipient_names` or `allowed_names` that is a customer used as proof.**
5. **Never repeat what the result hides.** If `text` is `null`, the words may not travel further.
6. **Do not send through another tool** when this check says no.

## Set up

Needs Node 20.19 or later. In this skill's folder:

```bash
npm install    # then builds
npx --no-install outbound-claim-verifier --draft examples/draft-good.json --registry examples/registry.json --json
```

The package is not on npm. `--no-install` stops npx from fetching a stranger's package of the same name.

The user fills the registry. Start from `examples/registry.json`; every field is in `references/registry.md`. You may draft records from documents the user gives you, with `"status": "draft"`. Only the user sets them to `approved`.

## Check a draft

```bash
npx --no-install outbound-claim-verifier --draft draft.json --registry registry.json --pin <sha256> --receipt receipt.json --json
```

- `--pin` stops a changed registry. The user gets the value from `outbound-claim-verifier pin --registry registry.json` and keeps it where agents cannot write.
- A `.json` draft holds channel, subject, body, recipients and headers, as in `examples/draft-good.json`. Any other file is read as the body only. Without `--channel` it counts as `cold_email`, the strictest one.
- Channels: `cold_email`, `email`, `proposal`, `landing_page`, `pitch`.
- Exit codes: `0` APPROVED, `2` NEEDS_CITATION_REWRITE, `1` BLOCKED, an error or wrong use.

## Claim taxonomy and grounding rules

| Class | Examples | Evidence that counts |
|---|---|---|
| `METRIC_OR_ROI` | "40% fewer errors", "3x ROI", "thousands of teams" | `case_study`, `product_spec`, `third_party_stat` |
| `CLIENT_PROOF` | Named customers, "trusted by", quotations | `case_study` |
| `CAPABILITY_OR_SLA` | "syncs with…", "24/7", "99.9% uptime", "the leading…" | `product_spec`, or a `case_study` for that customer |
| `PRICING_OR_TERMS` | Prices, discounts, "cancel any time", "no setup fee" | `rate_card` |
| `COMPLIANCE_OR_LEGAL` | SOC 2, ISO, HIPAA, "certified", "legally binding" | `attestation` |
| `TEMPORAL_ASSERTION` | Dates, "since 2012", "offer ends Friday", "only 3 left" | Any type |

A claim is grounded only if all of this is true:

1. **Same value and unit.** $49 a month is not $49 a year or $49 per user.
2. **Same subject.** The sentence names what the fact is about, such as "invoice errors".
3. **Same owner.** A customer's result stands next to that customer's approved name or description. A survey figure names its source. "We" and "our customers" do not count.
4. **Not stronger.** No "over", "every", "always" or "you will" that the evidence does not hold, and not the opposite direction.
5. **Approved and in date** on the day of the check.
6. **The right status.** "Audited" does not prove "certified". SOC 2 Type II does not prove Type I.
7. **Nothing added.** In a sentence about a customer or your product, every word that carries meaning must be in the evidence.

A sentence used word for word from the registry always passes.

## Prohibited phrases

These are `FORBIDDEN_CLAIM` and block the draft. No evidence can approve them, and a registry that holds one is refused.

- **Risk:** zero risk, no risk, risk-free, no downside, can't lose
- **Guarantees:** guaranteed compliance, guaranteed results, guaranteed ROI, we guarantee, results guaranteed. ("Money-back guarantee" is a price term and needs a rate card.)
- **Totals:** 100% secure, 100% accurate, 100% compliant, fully compliant, completely safe, total protection
- **Never and always:** never fails, never breaks, always works, cannot be hacked, error-free, flawless
- **Proof words:** bulletproof, foolproof, unhackable, audit-proof, future-proof
- **Legal outcomes:** will pass any audit, makes you compliant, instant compliance, you won't get fined
- **Money:** double your money, 10x your investment

Close variants, letter-spaced forms and forms with hidden characters count too. Names in `confidential_names`, and customers with `may_name: false`, are also forbidden.

## Contact and channel rules

| Rule | Channels |
|---|---|
| No email address, phone, card, IBAN or ID number, apart from `sender.contacts` | All |
| No matter tokens such as `[CLIENT_01]`, no internal numbers, no open placeholders | All |
| `from` and `Reply-To` are in `sender.contacts`; no recipient in `suppressed` | All, if given |
| `List-Unsubscribe` is well formed | All, if given |
| Visible way to opt out that works: a link, a reply, or the header | `cold_email` |
| The sender's postal address | `cold_email` |

## Read the result

| `disposition` | Meaning | Do this |
|---|---|---|
| `APPROVED` | Every claim is grounded | Hand over the draft with its `draft_sha256` |
| `NEEDS_CITATION_REWRITE` | At least one claim is `UNVERIFIED` | Replace the whole sentence with `suggested_rewrite`, or take it out. Check again |
| `BLOCKED` | A forbidden claim, or something in `issues` | Show the user the codes. Do not send |

Each claim has `span` and `sentence_span` (positions in the original subject, preheader or body), `reason`, `evidence_id` and `suggested_rewrite`. A rewrite is always an approved sentence, never a new one. `null` means that there is none. All reason codes are in `references/reasons.md`.

Before you show a rewritten draft, read it as a whole. An approved sentence can be true and still not fit.

## Dispatch gate contract

1. The sender gets the draft **and** `draft_sha256`. The hash covers channel, subject, preheader, body, sender, recipients and headers.
2. The sender runs the check again on the exact draft, with the pinned registry, right before it sends. `guardedSender()` does this as an adapter for `write-authority-firewall`.
3. A missing, changed or expired registry stops the sending. So does a changed draft.
4. An approval ends after 24 hours, or earlier if its evidence runs out.
5. Email needs `to`, so that recipients are checked against `suppressed`.
6. A receipt is not signed. Anyone who can write the file can fake it. Use `checkReceipt()` only if the receipt comes straight from the verifier and not through an agent.

```ts
const email = guardedSender({ registry, pin, gate, redactor, NotApplied, send });
await executeWithFirewall(proposal, { policy, adapters: { email }, store, audit }, ctx);
```

`gate` is a `PrivilegeGate` from `privilege-redaction-gate` and `redactor` a `MatterRedactor` from `shadow-ai-matter-redactor`. Both are optional. If one is connected and finds a matter detail, or fails, the draft is blocked. See `references/dispatch.md`.

## Say this plainly

- **It checks the draft against the registry, not against the world.** If the registry is wrong, an approved draft is wrong.
- It works with patterns, not with understanding. It can miss a claim made by hint, irony, a picture or a story over several sentences. A person should read important drafts.
- It is strict, so it also stops some harmless sentences. "We save you time" needs evidence.
- **A company name in lower case that is not on a list can slip through**, unless words such as "trusted by" stand before it.
- It reads English only. Text that looks like another language is blocked.
- It reads text and plain HTML. It does not open images, attachments or the pages behind links.
- The opt-out and address checks are basic hygiene. They do not prove that a mailing is lawful in the recipient's country. Ask a lawyer.
