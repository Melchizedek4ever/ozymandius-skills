# Clarity Framework

One way to build Clarity 7 smart contracts on Stacks: tested starters, fixed security rules, and checks that must pass.

- Starts a Clarinet project from working contracts: a token, an NFT collection, an STX vault and a PoX-5 signer manager
- Checks 14 rules that `clarinet check` does not, such as owner checks a phishing contract can pass
- Comes with 44 unit tests and 8 fuzz tests, including staking against the real `pox-5` contract in a simulated chain
- Explains how to upgrade older code to Clarity 7
- Walks through devnet, testnet and mainnet, and never handles your keys

**Needs:** Clarinet 4.3+, Node, Python 3.11+

**Try:** "Start a Clarity project with a vault that holds STX" or "Check this contract against the Clarity framework."

![The rule checker finding three bugs](screenshots/1-rule-checker.png)

![Staking pool tests passing](screenshots/2-staking-tests.png)

## Limits

- The starter contracts are **not audited**. Get an independent audit before a contract holds other people's money.
- The rule checker finds known patterns. It does not find logic mistakes.
- The signer manager starter supports STX-only staking with sBTC payouts. It refuses Protocol Bonds and Bitcoin payouts. Most operators should use the official `signer-manager-v2`.
- PoX-6 is not released. The skill says what the docs expect and does not guess the rest.
- No frontend.
- Current as of 26 December 2026. The skill tells the agent to check the live docs, because Stacks changes often.

## Install in Claude Code

```
/plugin install clarity-framework --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. The skill is licensed under the [GNU AGPL v3.0 only](LICENSE). The starter project in `template/` is under the [MIT licence](skills/clarity-framework/template/LICENSE-STARTERS.md), so you can use the contracts in your own projects, including closed ones.

The staking test setup follows the approach of [stx-labs/signer-managers](https://github.com/stx-labs/signer-managers) (MIT). Not affiliated with Stacks Labs or the Stacks Foundation.

The Ozymandius name and logos are not licensed for use on other products.
