# Connecting the ledger

In your own Node project, run `npm install /path/to/idempotency-ledger-check` after building the skill folder once.

## The short way

```ts
import { Ledger, NothingHappened, postgresStore, runOnce } from 'idempotency-ledger-check';

const ledger = new Ledger({ store: postgresStore(pool) });
const result = await runOnce(ledger, request, async ({ key, signal }) => {
  const res = await payments.create(body, { idempotencyKey: key, signal });
  if (res.status === 402) throw new NothingHappened(false, 'CARD_DECLINED'); // certain: nothing was paid
  return { payment_id: res.id };
}, { profile, probe });
```

`runOnce` claims, runs, and saves. It stops waiting at 80% of the lease and marks the outcome unknown. `result.executed` says whether this call ran the action. Check it as well as `status`: `EXECUTED`, `REPLAY`, `FAILED`, `CONFLICT_DENIED` or `HOLD_FOR_HUMAN_REVIEW`.

By hand: `checkOrAcquire()`, then `commitResult(lease, receipt)` or `releaseOrFail(lease, 'RETRYABLE' | 'TERMINAL' | 'UNKNOWN')`. Use `renewLease()` for long work. Both writes return `{ ok, reason }`; if `ok` is false, stop.

## Profile

One per kind of action, in a file the agent cannot change.

| Field | Default | Meaning |
|---|---|---|
| `action_type` | needed | Must equal the request's |
| `key_fields` | none | Paths that name the action. `*` stands for one step |
| `money_fields` | none | `path`, `unit` (`major` = 12.50, `minor` = 1250), and `currency` or `currency_path` |
| `volatile_fields` | none | Extra paths to leave out |
| `drop_common_volatile` | `true` | See SKILL.md |
| `scope` | `actor` | `tenant` leaves the actor out of the key |
| `lease_ms` | 60000 | Longer than the slowest normal run |
| `takeover_grace_ms` | 5000 | Extra wait after the lease |
| `max_attempts` | 3 | Tries in total |
| `retry_delay_ms` | 0 | Wait after a retryable failure, when using `runOnce` |
| `on_expired_lease` | `HOLD` | `VERIFY`, `TAKEOVER` |
| `downstream_idempotent` | `false` | The service refuses repeats of the same key |

## With write-authority-firewall

The firewall asks "may this run?". The ledger asks "did this already run?", also across runs, processes and restarts. Put the ledger inside the firewall's adapter:

```ts
import { NotApplied, executeWithFirewall } from 'write-authority-firewall';
import { guardAdapter } from 'idempotency-ledger-check';

const adapters = { payments: guardAdapter(payments, { ledger, tenant_id: 'acme', NotApplied,
  profiles: { 'payments.create_payment': { key_fields: ['invoice'], money_fields: [{ path: 'amount', unit: 'major', currency_path: 'currency' }], scope: 'tenant' } } }) };
await executeWithFirewall(proposal, { policy, adapters, store, audit }, context);
```

| Ledger | Firewall answers |
|---|---|
| Runs, or replays the receipt | `EXECUTED`. On a replay the tool was not called |
| Conflict, or certain that nothing happened | `DENY` with `ADAPTER_REFUSED` |
| Hold | `HOLD_FOR_HUMAN_REVIEW` with `OUTCOME_UNKNOWN` |

An action with no profile is refused. Without `key_fields`, the firewall's `idempotency_key` is the business key. Your adapter gets `call.ledger_key` and `call.fence`. Keep the firewall's `timeout_ms` below 80% of `lease_ms`.

## Stores

| Store | For | Note |
|---|---|---|
| `MemoryStore` | tests | Empty after a restart |
| `FileStore` | one computer, several processes | Own disk only, not a network drive. Used by the command line |
| `sqliteStore(db)` | one computer | `node:sqlite` (Node 22.13+) or `better-sqlite3`. Run `SQL_TABLE` once and set a busy timeout |
| `postgresStore(pool)` | production | A `pg` Pool. Run `SQL_TABLE` once. Read from the primary |
| `redisStore(client)` | production, with care | Turn on append-only files and `noeviction`. A failover can lose the last writes, and a lost record can mean a repeat. Prefer Postgres for money |

Your own store needs `get`, `insert` (only if new) and `replace` (only if the version matches). Return `true` only on a clear yes, and throw on trouble.

## Command line, for n8n, Make and scripts

```bash
idempotency-ledger-check acquire --proposal p.json --profile profile.json --ledger ./ledger --json > lease.json
# exit 0: run the action once. 3: already done, read "receipt". Anything else: stop
idempotency-ledger-check commit --ledger ./ledger --lease lease.json --receipt receipt.json
idempotency-ledger-check fail   --ledger ./ledger --lease lease.json --as unknown
```

Give every exit code its own branch, and send anything unexpected to a person. If the workflow cannot start commands, run the ledger as a small web service that you own.

**Webhooks:** check the sender's signature first. Then use the event ID as `business_key`, and answer a replay with success so the sender stops.
