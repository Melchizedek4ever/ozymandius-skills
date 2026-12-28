# Part B: Cards outside the US, and across currencies

For people who live, bank or spend outside the US. Do not assume that transfer partners, large welcome offers or US credit scores exist here.

## Contents

1. What to find out about the country
2. Currency costs
3. Local rewards
4. Paying a card in another currency
5. Cash back or points
6. Hybrid: some US, some not

## 1. What to find out about the country

Look these up for the country that issues the card, from the bank, the regulator or the central bank:

- **What kind of card it is.** Credit, charge, debit and prepaid cards have different rewards, fees and protections. In many places debit cards or mobile money are the main option.
- **Yearly costs.** Annual fee, sales tax on the fee, stamp duty or card levies, and whether spending a set amount waives the fee.
- **What earns nothing.** Often fuel, utilities, rent, tax, schools, insurance, wallet top-ups and government payments. Put these in `excluded`.
- **Earning in blocks.** Many programs give points for each full block spent, per purchase or per statement. Small purchases may earn nothing, so treat the result as the most they could get.
- **Minimum spend and caps.** Often monthly. Use `min_monthly_spend` and `cap_period`.
- **Who can apply.** Income, residence, visa length, a salary account or a deposit.
- **Rules on sending or spending money abroad.** Some countries limit foreign card spending or the purchase of foreign currency. Check the current rule with the bank or central bank. Never suggest a way around it.

## 2. Currency costs

Three separate costs can apply. Look for each one.

| Cost | Where to find it | Where it goes |
|---|---|---|
| The bank's foreign transaction fee | The card's list of charges | `fx_fee_pct` |
| The gap between the rate used and the mid-market rate | Compare a recent statement, or the card network's rate, with a central bank rate on the same day | Add it to `fx_fee_pct` |
| Conversion at the till or cash machine | The offer to pay "in your home currency" | Avoid it. Choose the local currency. |

- Take the day's rate from a central bank or card network and record the date. If the official and street rates differ, ask which one the person really gets.
- A 2% reward on a card with a 3% foreign fee is a loss. The sums show this as a negative and leave that spending off the card.
- Some fees apply even in the home currency when the shop is based abroad. Online subscriptions are the usual case.
- Within the EU, sellers and card providers must show some conversion charges as a markup over the European Central Bank rate. See [Regulation 2019/518](https://legislation.gov.uk/eur/2019/518/contents/data.html), and check the current text.

## 3. Local rewards

- Start with what the person already uses: their main bank, supermarket, fuel brand, airline and phone company.
- Co-brand cards can be good for one shop or airline. Test them on real spending with that brand.
- Find out what a point buys in local terms: statement credit, vouchers, bills, or miles. Work out the value of each and use the one they would choose.
- Check expiry dates, handling fees for redeeming, and minimum amounts.
- If a local bank does convert points to an airline, look up the ratio and the fee, and use `redemptions`.

## 4. Paying a card in another currency

- Put the whole cost of getting money to the card in `funding_pct`: the transfer fee as a share of a typical payment, plus the exchange markup.
- Check that the payment arrives before the due date. Late interest wipes out any rewards.
- Check that the bank accepts payments from abroad and from an account in that name.
- If the card's currency tends to move against their income, say so. A sum at today's rate does not show it.

## 5. Cash back or points

Prefer cash back or statement credit when any of these is true:

- There is no transfer partner they would use, or no seats on their routes
- Points expire before they could earn enough
- Points are worth no more than the cash choice after fees
- They want something simple

Prefer points when they have a named trip, have checked that seats exist, and the value per point clearly beats cash.

## 6. Hybrid: some US, some not

- Work out each country's cards under its own rules. Then compare all of them in one case, in the home currency.
- **Moving to the US:** history from abroad often does not carry over. Some issuers can look at it, so check which. Keep old accounts open until the move is settled, if the bank allows it.
- **Leaving the US:** ask each issuer about foreign addresses and phone numbers. Move to cards with no annual fee and no foreign transaction fee where that makes sense. Use up points tied to a US address.
- **Living abroad with US cards:** give a true address and residence. Never suggest a borrowed address.
- Points programs may be separate in each country even under one brand. Check before saying that points can be combined.
- Tax, reporting and exchange rules can apply in both countries. Name the issue and send them to a professional who covers both.
