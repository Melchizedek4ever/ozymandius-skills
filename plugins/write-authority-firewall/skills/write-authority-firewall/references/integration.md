# Connecting tools and workflows

In your own Node project, run `npm install /path/to/write-authority-firewall` after building the skill folder once.

## Adapter

```ts
import { executeWithFirewall, MemoryStore, NotApplied, openAuditFile, type ToolAdapter } from 'write-authority-firewall';

const crm: ToolAdapter = {
  async preview(call, signal) {
    const now = await api.getContact(call.resource.id, { signal });
    return { before: { phone: now.phone }, after: { phone: call.args.phone ?? now.phone } };
  },
  async execute(call, signal) {
    const res = await api.updateContact(call.resource.id, call.args, { signal, idempotencyKey: call.idempotency_key });
    if (res.status === 422) throw new NotApplied(); // certain that nothing changed
    return { output: { id: res.id }, after: { phone: res.phone } };
  },
};

const deps = { policy, adapters: { crm }, store: new MemoryStore(), audit: openAuditFile('audit.jsonl') };
const result = await executeWithFirewall(proposal, deps, { actor_id, run_id, approvals, dry_run: false });
```

- `preview` must not change anything. Leave out values that move by themselves, such as timestamps, or approvals will never match.
- Use `call`, never the original proposal. `call` is the checked copy.
- Throw `NotApplied` only when certain. Any other error, and any timeout, locks the idempotency key until a person has looked.
- A timeout sends an abort signal, but the service may still finish the work. That is why the outcome is "unknown".
- Load `policy` from a file the agent cannot write to.

## State store

Implement `StateStore` (`src/store.ts`) on your database. What matters:

- `reserve()` is **one transaction**: take the key, check and add to every counter, mark the approval used. With PostgreSQL, use serializable isolation and a unique index on the key.
- `lookup()` returns `UNKNOWN` for a lease that ran out with no result. Never return `NEW`.
- `settle('RELEASED')` gives back the key and counts, never the approval.
- After a person has settled an unknown outcome, they mark that key in the database as committed, or delete it if nothing happened.

## Audit trail

`openAuditFile()` adds one JSON line per event and flushes it to disk. `INTENT` is written before the tool runs, `OUTCOME` after every decision. An `INTENT` with no `OUTCOME` means the process stopped in between: check the tool. Use one `AuditLog` per file, in one process. For real write protection, send events to storage that blocks changes. Check a file with `verify-audit --file audit.jsonl`.

## n8n, Make and other workflow tools

Run the firewall as a small web service that you own, and keep the tool's credentials there and not in the workflow.

1. The workflow sends the proposal. The service signs the caller in and sets `actor_id` and `run_id` itself.
2. Switch on `status`. Give `DENY` and `HOLD_FOR_HUMAN_REVIEW` their own branch, and send anything unexpected there too.
3. On `PENDING_APPROVAL`, send `approval` to the approver, then pause the workflow until the signed file comes back.
4. Send the same proposal again with `approvals`.

A "yes" button in chat or email is not a signature. If you want one, the button must lead to a page where the approver signs in, and that page holds the signing key.

The `--policy … --proposal …` command suits a build check or a quick test. It never runs a tool.
