# Clarity 7 and upgrading older code

Sources: docs.stacks.co, "Epoch 4.1 Consensus Changes", "Epoch 4.0 Consensus Changes" and the function reference, read 26 December 2026.

Clarity 7 has been live since Epoch 4.1 (Bitcoin block 979,500, 10 December 2026). Every new contract must use it. Contracts deployed earlier keep running unchanged, so there is nothing to migrate on chain. You only upgrade code you are about to deploy again.

```toml
[contracts.my-contract]
path = "contracts/my-contract.clar"
clarity_version = 7
epoch = "latest"
```

Set both. If both are missing, Clarinet falls back to Clarity 1.

Tools: Clarinet 4.2+ and `@stacks/transactions` 7.8.0+ send the transaction type the network now requires. Older versions are rejected.

## Replace

| Old | Now |
|---|---|
| `(as-contract expr)` | `(as-contract? ((with-stx amount)) expr)`. Returns a response, so wrap it in `try!` |
| `(as-contract tx-sender)` for your own address | `current-contract` |
| `block-height` | `stacks-block-height`, or `burn-block-height` |
| `get-block-info?` | `get-stacks-block-info?` or `get-tenure-info?` |
| `at-block` | Removed. Save the value when it changes |
| `with-stacking` | `with-staking` |
| `pox-4` calls | `pox-5`. Every `pox-4` call except read-only ones fails |

## What Clarity 7 newly rejects

- A local name that matches a top-level definition. Rename the local one.
- Tuples with different fields in the two branches of an `if`, in a `list`, or in `is-eq`.
- A `fold` whose starting value does not fit its result type.
- The wrong number of arguments in calls to your own functions, `map-set`, `var-set` and similar.
- `replace-at?` with an empty element.

At runtime, `from-consensus-buff?` returns `none` unless a tuple has exactly the declared fields.

Contract calls sent as transactions must target public functions. Calling a read-only function that way now fails.

## Worth using

| Function | Since | Use |
|---|---|---|
| `restrict-assets?` | 4 | Limit what a call to another contract may take from someone |
| `contract-hash?` | 4 | Approve a contract by its exact code |
| `stacks-block-time` | 4 | Clock time of the block |
| `secp256r1-verify` | 4 | Passkey signatures. From Clarity 5 the hash is used as given |
| `to-ascii?` | 4 | Turn values into text |
| `with-staking`, `with-pox` | 6 | Allow staking actions inside `as-contract?` |
| `get-bitcoin-tx-output?`, `verify-merkle-proof` | 6 | Prove a Bitcoin payment. Hashes are in internal byte order |
| `ed25519-verify` | 6 | Ed25519 signatures |
| `concat` with 3 or more parts | 6 | Cheaper than nesting |

Check exact signatures at https://docs.stacks.co/reference/clarity/functions.md before using one.

`as-contract?` and `restrict-assets?` return `(err index)` for the first allowance that was broken, or `(err u128)` for an asset you did not list. These numbers can collide with your own error codes, so start yours at `u200` or higher if callers need to tell them apart.
