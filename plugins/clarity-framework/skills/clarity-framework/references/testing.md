# Testing

Two layers. Unit tests prove the cases you thought of. Fuzz tests look for the ones you did not.

## Unit tests (Vitest and the Clarinet SDK)

`tests/helpers.ts` has the shared helpers. For each public function, test:

1. It works, and the state and balances afterwards are exact.
2. Every error code it can return.
3. The wrong caller, including the owner on users' assets.
4. For admin functions, a call through a phishing contract: `callThroughForwarder(contract, function, args, victim)`.
5. Zero, the maximum, and one past the maximum.

After any test that moves money, compare the contract's real balance with its own records.

Simnet starts fresh for each test. Mine Bitcoin blocks with `simnet.mineEmptyBurnBlocks(n)`.

`npm run test:report` writes coverage and costs. Coverage shows which lines ran, not whether the result was checked.

**Prove a test works.** Break the rule in the contract, for example by replacing the owner check with `true`, and confirm a test fails. Then put it back. Do this for every rule that protects money.

## Fuzz tests (Rendezvous)

They live at the bottom of the contract. `;; #[env(simnet)]` above each definition keeps it out of real deployments **only when you deploy with Clarinet**. Other tools would publish it.

- `(define-private (test-...))` takes random inputs. Return `(ok true)` to pass, `(ok false)` to skip inputs that do not apply, `(err ...)` to fail.
- `(define-read-only (invariant-...))` must stay true after any sequence of calls. It needs the `context` map and `update-context` function, as in the starters.

Write an invariant for each thing that must never happen: the vault can always pay everyone, supply never passes the limit.

```
npx rv . vault invariant --runs=1000
npx rv . vault test --runs=1000
```

**Read the counts at the end.**

- "No test functions found" still exits with success. The usual cause is `define-public` on a test (CF11).
- A public function with 0 successful calls was never really tested. Random addresses almost never match a rule such as "sender must be you", so `transfer` in the token starter shows 0. Unit tests must cover those.
- Mostly skipped inputs mean the skip condition is too wide.

A failure prints a seed. Replay it with `--seed=N`, fix the contract, then add a unit test for that case.

## What these tests cannot show

Simnet does not cover real wallets, network fees, post-conditions set by an app, or Bitcoin timing. Use testnet for those.
