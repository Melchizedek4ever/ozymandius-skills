# Connect it to a sender

## Check in code

```ts
import { verifyOutbound } from "outbound-claim-verifier";

const r = await verifyOutbound(draft, { registry, pin, gate, redactor });
if (r.disposition !== "APPROVED") return r;   // show r.claims and r.issues
```

It never throws for bad input. Bad input comes back as `BLOCKED`.

## Hooks

| Option | Takes | Blocks when |
|---|---|---|
| `gate` | `PrivilegeGate` from `privilege-redaction-gate` | It does not pass the text, or finds a client, matter, counsel, party, ID or other protected detail |
| `redactor` | `MatterRedactor` from `shadow-ai-matter-redactor` | It blocks the text, or finds a client, matter, party, counsel, docket, ID or clause |

Ordinary people, companies, amounts and addresses do not block. Approved customer names and your own contact details are taken out before the tools see the text. The draft itself is never changed.

```ts
const gate = new PrivilegeGate({ mode: "balanced" });
const redactor = new MatterRedactor({ policy: matterPolicy });
```

## As an adapter for write-authority-firewall

```ts
import { executeWithFirewall, NotApplied } from "write-authority-firewall";
import { guardedSender } from "outbound-claim-verifier";

const email = guardedSender({ registry, pin, gate, redactor, NotApplied,
  send: async (draft, call, signal) => mailer.send(draft, { idempotencyKey: call.idempotency_key, signal }) });
```

The agent proposes `args: { draft, draft_sha256 }`. The policy lists every path it may use:

```json
{
  "id": "send", "tool": "email", "actions": ["send_email"], "roles": ["sales"], "tier": "LOW_RISK_WRITE",
  "resource": { "type": "campaign", "ids": ["*"] },
  "allowed_args": ["draft_sha256", "draft.schema", "draft.channel", "draft.subject", "draft.preheader", "draft.body",
    "draft.from", "draft.to.*", "draft.recipient_names.*", "draft.headers.*"],
  "limits": { "per_run": 20, "per_actor": { "count": 100, "window_seconds": 86400 } }
}
```

1. `preview` checks the draft. If it is not approved, the firewall answers `HOLD_FOR_HUMAN_REVIEW` with `PREVIEW_FAILED`, and nothing is sent.
2. `execute` checks it once more right before `send`. If something changed in between, it throws `NotApplied` and nothing is sent.
3. `pin` is required here. Load it from the host's settings, never from the agent.
4. Load `registry` fresh for each send if it can change. A getter works: `get registry() { return load(); }`.
5. The firewall takes proposals of up to 256 KB. Send long landing pages another way.

Keep the mail service's key in the process that runs the firewall. If the agent can reach the key, it can walk around the gate.

## With a receipt only

For a workflow step that cannot run the verifier:

```ts
const ok = checkReceipt(receipt, draft, { registry_sha256: pin });
if (!ok.ok) throw new Error(ok.problem);
```

It compares the draft hash, the registry hash, the result and the time. For email it also wants to know that recipients were checked. The receipt is **not signed**, so take it straight from the verifier's own output.

`draft_sha256` is the SHA-256 of `outbound-claims:draft:v1`, a line break, and the draft as JSON with sorted keys, no spaces and defaults filled in. Use `draftHash(draft)`.
