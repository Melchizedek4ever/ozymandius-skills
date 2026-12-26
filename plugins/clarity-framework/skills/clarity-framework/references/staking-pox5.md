# Staking with PoX-5

Sources: docs.stacks.co staking pages, `pox-5.clar` at stacks-core 4.1.0, the live contracts on both networks, and docs.hiro.so, read 26 December 2026.

**Check first.** Fetch https://docs.stacks.co/operate/staking-stx.md and https://docs.stacks.co/learn/bitcoin-staking.md before writing staking code. If they name a version newer than PoX-5, stop and tell the user this page is out of date.

## How it works

- Users call `stake` on `pox-5` and name a **signer manager**, which is a contract. Their STX locks in their own account. The manager never holds it.
- Running alone and pooling are the same thing: a solo staker has a manager with one member.
- Rewards arrive as sBTC. The manager collects them with `claim-rewards` and shares them out.
- A pool needs 50,000 STX in total to receive rewards. There is no minimum per staker.
- Staking is closed during the prepare phase, the last 100 Bitcoin blocks of a cycle. A mainnet cycle is 2,100 blocks, about two weeks.
- Locks last 1 to 96 cycles. `stake-update` extends, increases or changes manager. `unstake` ends the lock at the end of the current cycle.
- **Protocol Bonds** pair locked BTC with STX for 12 cycles and need a place on an allowlist. An account has a bond or an STX-only stake, not both.

| | Mainnet | Testnet |
|---|---|---|
| pox-5 | `SP000000000000000000002Q6VF78.pox-5` | `ST000000000000000000002AMW42H.pox-5` |
| sBTC | `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token` | `SN3VMHXEN64ZZF71JQ5VESXDWTR301XTTXGF4J8F1.sbtc-token` |

Write the mainnet addresses. Clarinet 4.3 swaps both on other networks.

## Use the starter, or the reference?

**Most operators should deploy `signer-manager-v2`**, the reference contract, following https://docs.stacks.co/operate/deploy-a-signer-manager-contract.md. The docs list an audit of it from December 2026. It supports Bitcoin payouts and bonds. Note that its fee ceiling starts at 100% until the admin lowers it with `set-max-fees`.

Use the `signer-manager` starter to learn, or as a small base for custom rules. **It has not been audited.** Say this to the user every time.

| | Starter | signer-manager-v2 |
|---|---|---|
| Fee | Starts at 5%, can only go down | Changeable up to a ceiling |
| Who can join | Listed stakers, until opened | Everyone, optional list |
| Payouts | sBTC only | sBTC or Bitcoin |
| Protocol Bonds | Refused | Supported |

Change `STARTING_FEE_BIPS` before deploying. It cannot go up afterwards.

## Running the starter

1. Deploy it. The deployer becomes the owner.
2. The signer key holder signs a one-time grant on the signer machine: https://docs.stacks.co/operate/staking-stx/generate-signer-signature.md. The key never leaves that machine, and never comes to you.
3. The owner calls `register` with the contract itself, the public key, the auth id and the signature.
4. The owner calls `set-staker-allowed` for each staker, or `set-open-to-all`.
5. Stakers call `stake` on `pox-5`, with `none` as the last argument.
6. After each payout point (two per cycle), someone calls `calculate-rewards` on `pox-5` if nobody has, then `pull-rewards`, then `pay-staker` for each staker. Anyone can call all three.

Rounding can leave a few sats in `owed-to-stakers` that nobody can claim. That is expected, and the owner cannot take them.

## Watching a pool

Hiro's API shows staking data without a key, up to 150 requests a minute. These only read, so they are safe to call. Base address: `https://api.hiro.so/extended/v3`.

| Path | Shows |
|---|---|
| `/staking/cycles/current` | Cycle number, and when the prepare phase starts |
| `/staking/signers/{manager}` | Whether a manager is registered. 404 means it is not |
| `/staking/signers/{manager}/stakers` | Who stakes with it. Use this for the `pay-staker` list |
| `/principals/{address}/staking` | One staker's locked STX, and rewards earned and claimed |

`{manager}` is the full contract address with its name. Long lists come in pages: pass `cursor.next` back as `cursor`. The contract decides what is owed, so check `get-payable` before paying.

Some guides on docs.hiro.so still describe PoX-4. Do not copy contract code from them without running the checks.

## Rules for any signer manager

- `validate-stake!` accepts calls only from `pox-5` (CF10). Otherwise anyone can write another staker's settings.
- It cannot call back into `pox-5`. That fails with `u49`.
- It also runs on `stake-update`, so removing someone from a list stops them extending.
- Refuse options you do not support, instead of ignoring them. A staker who asked for a Bitcoin payout must not find out at payout time.
- Keep staker money and fees in separate totals.
- Contracts that stake their own STX need `(with-staking total)` inside `as-contract?`. The amount is the new total, not the increase. Ending a stake needs `(with-pox)`.

Common `pox-5` errors: `u17` no signer grant, `u19` already staking, `u23` manager not registered, `u24` start height not in the current cycle, `u47` prepare phase, `u53` rewards paused.

## PoX-6: not released

As of 26 December 2026 no PoX-6 contract or specification was found. The docs only mention it as the planned successor. What they say it is expected to bring:

- Bond limits and rates set by an algorithm, instead of by the Stacks Endowment
- Bonds without the manual allowlist
- A fresh decision on the 1,000 STX block reward

**Do not write PoX-6 code or guess its functions.** To be ready for it:

- Do not make a contract hold stakers' STX, so they can move on their own.
- Keep every `pox-5` call in a few functions. A deployed contract cannot be pointed at a new version, so plan to deploy a new manager and have stakers move.
- Expect locks to end at the switch. When PoX-5 replaced PoX-4, all locked STX unlocked at once and everyone had to stake again.
