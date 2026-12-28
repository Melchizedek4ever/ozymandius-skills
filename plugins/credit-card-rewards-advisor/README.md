# Credit Card Rewards Advisor

Find out which cards, points and miles are really worth it for you, with sums you can check.

- **Asks a few questions first,** and only what it still needs to know
- **Tests every annual fee** against the credits and perks you would really use
- **Compares sets of cards,** so you see what you would lose by dropping one
- **Works outside the US too,** with exchange costs, local rewards and cards in two countries
- **Compares points with cash** for a trip, after fees and transfers
- **Marks what it could not confirm,** so you know what to check before you act

**Try:** "My card's annual fee is due in March. Should I keep it?" Or: "I live in Ghana and have a US card. Which one should I use for what?"

Needs Python 3.9+ and an AI agent that can search the web.

![A plan for made-up US cards](screenshots/1-us-plan.png)

![A plan for someone with cards in two countries](screenshots/2-cross-border.png)

## Limits

- It is decision support, not financial, legal or tax advice.
- Card terms change often. It looks them up and dates them, but confirm with the issuer before you apply, cancel or move points.
- It cannot see award seats or your accounts, and cannot tell you if you will be approved.
- What a point is worth is a judgement. It shows the result if points are worth 25% less.
- If you carry card debt, it will tell you to deal with that first.
- The sums run on your computer. What you share in chat goes to your AI provider, so never share card numbers or logins.

Not made or endorsed by any bank, airline or hotel. The example cards are made up.

## Install in Claude Code

```
/plugin install credit-card-rewards-advisor --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
