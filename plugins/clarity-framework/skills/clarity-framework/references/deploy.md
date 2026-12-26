# Deploying

A deployed contract cannot be edited or removed. A mistake means a new contract and moving every user.

## Before any network

- [ ] `clarinet check`, `check_clarity.py`, `npm test` and `npm run fuzz` all pass
- [ ] Names, symbols, limits, fees and starting values are final, not the starter's examples
- [ ] The trust model at the top of the contract is still true
- [ ] `git status` is clean, and `settings/Testnet.toml` and `settings/Mainnet.toml` are ignored by git

## Keys

The user creates `settings/Testnet.toml` and `settings/Mainnet.toml` and types in the seed phrase. The agent does not open these files. `clarinet deployments encrypt` encrypts the phrase. Use a separate account for deploying, holding only enough STX for fees.

The deploying account becomes the owner. For anything valuable, move ownership to a multisig straight after: `propose-owner`, then `accept-ownership` from the multisig.

## Testnet

```
clarinet deployments generate --testnet --medium-cost
```

Read `deployments/default.testnet-plan.yaml` with the user: contract names, sender, cost, `clarity-version: 7`. If a contract uses sBTC, `contract-remaps` should show the testnet token. Then, after a clear yes, the user runs:

```
clarinet deployments apply --testnet
```

Use every function from a real wallet, including the ones that should fail. For staking, wait through a full payout.

## Audit

Get an independent audit before mainnet if the contract holds other people's money. Passing tests is not an audit. Give the auditor the trust model, the invariants and the test results.

## Mainnet

```
clarinet deployments generate --mainnet --medium-cost
```

Read the plan again. Mainnet plans do not publish the trait contracts, because they already exist there. After a clear yes, the user runs `clarinet deployments apply --mainnet`.

Then check in the explorer:

- [ ] The transaction succeeded. A transaction ID alone does not show that
- [ ] The source matches your file, and the test functions are not in it
- [ ] The owner is the address you expect
- [ ] A small real transaction works before you announce anything

Tag the commit you deployed, and record the contract address, transaction ID and plan file.

## Apps that call the contract

Send transactions in deny mode, with a post-condition for each asset that should move. That is what protects users of functions that check `tx-sender`.
