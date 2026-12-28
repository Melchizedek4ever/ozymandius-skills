# How to judge a card, and how to fill in the case file

## The method

1. **Start from spending, not from cards.** Map a normal year into buckets. Then look for cards that fit those buckets.
2. **Count what they will use.** A perk they would not pay for is worth nothing. Lounges and free bags count only at the airports and airlines they really use.
3. **Give each fee a job.** The fee has to be beaten by credits they would use, fees avoided and extra rewards over a no-fee card.
4. **Compare sets, not single cards.** Two good cards can do the same job. What matters is what is lost if one is dropped.
5. **Earning is half of it.** Points are worth what they can be used for. Settle the likely use before choosing what to earn.
6. **Check that the tier is reached.** Caps, chosen categories, minimum spends and activation steps often cut the headline rate.
7. **Look past the welcome offer.** Judge a card on an ordinary year first.
8. **Match the effort.** A plan the person will not keep up with is worth less than a simple one.

## Case file

| Part | What goes in it |
|---|---|
| `profile` | The person, as in `intake-schema.json`. `home_currency` is used for all results. |
| `fx` | What one unit of another currency is worth in the home currency, such as `{"EUR": {"value": 1.1, "source": "...", "as_of": "..."}}` |
| `baseline_pct` | What a no-fee card they could easily get would return, in percent. Used for breakeven. |
| `cards` | Up to 8, both held and possible |
| `redemptions` | Ways to use points that they are weighing up |

### Cards

- `status`: `held` or `candidate`. Add `"keep": true` if they will not give it up.
- `kind`: `points` or `cash`. `currency` is what the card is billed in, if not the home currency. All amounts on a card use its billing currency.
- `unit_value`: what one point is worth to this person, in the billing currency. One cent is 0.01. Leave it out for cash back.
- `annual_fee`, and `first_year_fee` if the first year differs.
- `base` and `earn`: `units` earned `per` amount spent. 2% cash back is `{"units": 2, "per": 100}`. One mile per 1.50 spent is `{"units": 1, "per": 1.5}`. `earn` also names its `buckets`.
- `cap`: the most spending that earns the rate in each `cap_period` (month, quarter or year). Buckets in one `earn` entry share the cap. Spending over it earns the base rate. The sums assume even spending, so warn people whose spending is lumpy.
- `surcharge_pct`: what a shop, landlord or tax office adds for paying by card.
- `excluded`: buckets that earn nothing on this card.
- `fx_fee_pct`: the fee on spending in another currency. `funding_pct`: what it costs to turn home currency into the card's currency to pay the bill.
- `min_monthly_spend`: below this, no rewards are counted.
- `credits`: `face` is the advertised yearly total. `would_pay` is what they would have spent on it anyway. Without `would_pay` it counts as zero.
- `perks`: fees avoided, as `times` a year and what each time `saves_each`. Give the same perk the same name on every card, and it counts once.
- `bonus`: `units`, `spend` needed and `months` allowed. It counts only if normal spending reaches it.

### Redemptions

- `cash_price`: today's price for the same thing. `would_pay`: the most they would really pay for it, if less.
- `units`: points charged by the airline, hotel or bank. `fees`: cash still due.
- `transfer_ratio`: partner points for each point sent. `transfer_bonus_pct` and `transfer_step` if they apply.
- `units_missed`: points they would have earned by paying cash.
- `cash_out_value`: what one point is worth as cash, in the redemption's currency.

## The sums

- **Net a year** = rewards + counted credits + fees avoided - annual fee - foreign, funding and card-payment costs
- **Breakeven spend** = yearly spending, at the same mix, where the card first beats the no-fee alternative. `null` means it never does.
- **Value per point** = (cash price or what they would pay, whichever is less, - fees still due) / (points sent + points missed)
- **Best set** tries every combination within their limits on fees and new cards. The default limit is two new cards.

Not included: interest, insurance, status, resale value of gift cards, tax, and the effort involved. Mention these in words if they matter.

## Sources

These rules are written fresh from general consumer guidance and the published reviews of card journalist Jason Steele, such as [this one on a premium card](https://cardcritics.com/credit-cards/card-issuer/bank-of-america/bank-of-america-premium-rewards-elite-review/) and [this one on a housing card](https://cardcritics.com/credit-cards/card-issuer/bilt-card-issuer/bilt-obsidian-card-review/), read on 28 December 2026. This skill is not his, and he has not reviewed or endorsed it.
