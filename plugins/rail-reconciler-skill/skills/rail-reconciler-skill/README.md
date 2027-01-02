# Rail Reconciler

Find out whether two payment files really agree, to the last cent.

- Matches a processor, ledger, bank, ACH, SEPA, wire or stablecoin CSV against another
- Joins many charges to the one payout they belong to
- Lists every open line with its variance and a hint, such as a fee that explains it
- Checks opening and closing balances, so that missing rows are noticed
- Carries open lines into the next period
- Writes a receipt that `dealroom-packet-skill` reads as evidence

**Install:** Node 20.19 or later, then `npm install` in the skill folder. Run `npx --no-install rail-reconciler-skill --config examples/settings.json --out demo-run` to see it work.

**Try:** "Our card payouts for December do not add up to the bank statement. Reconcile the two exports and show me what is open."

## Limits

- It proves that two files agree, not that either of them is true.
- It reads CSV and similar text files, not PDF, Excel, MT940 or CAMT.
- It never converts currencies, posts entries or moves money.
- Runs with USDC or USDT do not get the receipt for `dealroom-packet-skill`.

## Install in Claude Code

```
/plugin install rail-reconciler-skill --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
