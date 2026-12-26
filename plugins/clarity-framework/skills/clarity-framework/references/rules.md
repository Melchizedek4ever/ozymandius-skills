# Contract rules

Each rule has a reason. The CF numbers are reported by `scripts/check_clarity.py`; `clarinet check` covers the rest.

## Who may call

**Admin functions: direct calls only (CF05).** `tx-sender` is whoever signed. `contract-caller` is whoever called this function. If the owner is tricked into calling a malicious contract, `tx-sender` is still the owner.

```clarity
(define-private (assert-owner)
  (ok (asserts!
    (and
      (is-eq tx-sender contract-caller)
      (is-eq tx-sender (var-get contract-owner))
    )
    ERR_NOT_OWNER
  ))
)
```

Call it as `(try! (assert-owner))` before anything else. A multisig or DAO contract can still be the owner: inside its `as-contract?`, both values are that contract.

**Asset functions: `tx-sender`.** Functions where users move their own assets check `tx-sender`, so wallets, exchanges and pools can call them. Demanding a direct call there breaks composability. The user is protected by post-conditions in the wallet, so apps must send transactions in deny mode with exact amounts. Where you can, also make misuse pointless: the vault only ever pays the depositor.

A function that sets where someone's money goes, or gives a third party control of it, is an admin function for that user. Require a direct call.

**Callbacks: name the caller (CF10).** A function meant to be called by one contract checks `contract-caller` against that contract.

**Two-step ownership.** `propose-owner`, then `accept-ownership` from the new address. A mistyped address then changes nothing.

## Moving assets

- **Exact allowances (CF04).** `(as-contract? ((with-stx amount)) ...)`. Never `with-all-assets-unsafe`. `with-ft` takes the contract, the name used in `define-fungible-token`, and the amount.
- **Save the user first (CF06).** Inside `as-contract?`, `tx-sender` is the contract. `(let ((user tx-sender)) ...)`.
- **The body of `as-contract?` must not end in a response.** Wrap the last call in `try!`.
- **Record first, pay second.** Update balances before sending. A failed transfer undoes both.
- **Contracts passed in by the caller are hostile (CF09).** Compare `(contract-of param)` with an approved list before calling one. Wrap a call to a contract you do not control in `restrict-assets?`.
- **Keep separate totals for separate owners.** Users' money and fees never share a counter. Test that the balance covers their sum.
- **The owner cannot stop people leaving.** Pause deposits, never withdrawals. If the user insists on a full pause, say so in the trust model.
- **Terms only get better for users.** Prefer fees that can only go down. If a fee can go up, cap it with a constant and delay the change.

## Numbers

- Overflow and underflow abort the whole transaction, so nothing is lost, but the user gets no useful error. Compare with a subtraction: `(<= amount (- MAX total))`.
- Multiply before dividing. Division rounds down: decide who gets the remainder and write it down.
- Reject zero amounts with a named error.

## Errors and events

- `ERR_` constants, one number range per contract (100s, 200s, 300s). No bare `(err u1)` in functions (CF07).
- No `unwrap-panic` where a caller could trigger it. Use `unwrap!` or `try!` with a named error.
- Every state change prints `{ event: "name", ... }` (CF08). SIP-010 transfers are the exception: print the bare memo.

## Time and randomness

- `burn-block-height` for days and longer. `stacks-block-height` for order. `stacks-block-time` for clock time, with room for some drift.
- Nothing on chain is a secure random number. Miners can influence block data. Do not build lotteries on it.

## Lists and storage

- Lists have a fixed maximum and cost grows with it. Do not loop over all users. Let each user claim their own share.
- Do not store a value you can work out, unless it is a running total you test.

## Addresses

- Write mainnet addresses in contracts (CF13). Clarinet 4.3 swaps `pox-5`, sBTC and requirements for the right ones on simnet, devnet and testnet. Other deployment tools do not.
- Use `current-contract` for your own address.

## Style

`kebab-case` for functions, variables and maps. `SCREAMING_SNAKE_CASE` for constants. End a name with `_` if it is unused on purpose. Order: traits, errors, constants, state, user functions, admin functions, private helpers, read-only functions, fuzz tests. Format with `clarinet fmt --in-place`.
