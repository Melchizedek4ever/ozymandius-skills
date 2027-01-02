# Connecting other tools

## privilege-redaction-gate, for PDF, Word and images

```ts
const gate = new PrivilegeGate({ mode: 'strict', rules });
const red = new MatterRedactor({ policy, gate });
```

Each attachment goes through the gate first. Only `PASS` is used, and its text is then checked again here. The gate's `[CLIENT_01]` becomes `[GATE_CLIENT_01]`, so the two kinds of token cannot be mixed up.

Undo in this order: first `red.rehydrate(reply).text`, then `gate.vault.rehydrate(...)`. Both stay local.

## automation-payload-guard, for the shape of the request

```ts
const run = createGuard({ registry, receipts });
const guard = (payload) => run({ workflow_id: 'assistant', step_id: 'llm-out', headers: {}, context: {}, payload: JSON.stringify(payload) });
const red = new MatterRedactor({ policy, guard });
```

The guard sees only the redacted payload. Anything but `PASS`, or a changed payload, blocks. Amounts are text such as `[AMOUNT_01]` by then, so the contract for this step must allow text there.

If the guard runs before this skill, use `fromGuard(result)`. It throws unless the guard passed.

## A local name finder

```ts
const ner = async (text) => [{ text: 'zythos', class: 'COUNTERPARTY' }];
```

It must run on your own computer, because it reads the original. Each `text` must occur in the input. An error or a wrong answer blocks.

## In front of a model call

Put `redact` in the one function that all calls go through. A check that callers must remember will be forgotten.
