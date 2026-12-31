# Idempotency Ledger Check

Stop retries, webhook replays and agent loops from paying, sending or changing something twice.

- Recognises the same action even when it is written differently
- Lets one run through at a time and gives repeats the saved receipt
- Refuses the same invoice with a different amount
- Holds for a person when nobody knows whether an earlier run went through
- Stores its records in files, SQLite, Postgres or Redis
- Fits inside `write-authority-firewall`

**Install:** Node 20.19 or later, then `npm install` in the skill folder. Run `node examples/demo.mjs` to see it work.

**Try:** "Make our invoice payment step safe to retry. One payment per invoice, whichever agent asks."

## Limits

- It protects only actions that go through it, and only while its records are kept.
- You write the call to each service. None are included.
- It cannot recall a call that an old run has already sent. Pass the key on to the service as well.

## Install in Claude Code

```
/plugin install idempotency-ledger-check --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](../../LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. It uses Zod (MIT), which `npm install` adds.

The Ozymandius name and logo are not licensed for use on other products.
