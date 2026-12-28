"""Draws the summary page for rewards_math.py. Nothing is loaded from the web."""
import html

CSS = """*{box-sizing:border-box}body{margin:0;background:#fff;color:#16261f;font:17px/1.5 system-ui,sans-serif}main{max-width:1040px;margin:auto;padding:36px max(3vw,16px)}
h1{font-size:clamp(26px,3.4vw,34px);line-height:1.12;letter-spacing:-.02em;margin:0 0 8px;max-width:36ch}h2{font-size:23px;margin:36px 0 8px}p{margin:4px 0 10px;max-width:72ch}
.warn{background:#fdf0d5;border-radius:12px;padding:14px 18px;margin:18px 0}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:9px 16px 9px 0;border-top:1px solid #cdd8d2;vertical-align:top}thead th{border:0;font-weight:600}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}th.n{white-space:normal;vertical-align:bottom}td:first-child{min-width:170px}.pick{font-weight:700}.down{color:#a3212c}footer{margin-top:36px;padding-top:14px;border-top:1px solid #cdd8d2;color:#43564c}"""
TRACK = {"us": "US cards", "global": "Cards outside the US", "hybrid": "Cards in and outside the US"}


def page(r):
    e, cur = lambda s: html.escape(str(s)), r["currency"]
    amount = lambda v: "Never" if v is None else ("\u2212" if round(v) < 0 else "") + f"{abs(round(v)):,}"
    cell = lambda v: f"<td class='n{' down' if v is not None and round(v) < 0 else ''}'>{amount(v)}</td>"

    def table(heads, rows):
        top = "".join(f"<th scope=col{' class=n' if n else ''}>{h}</th>" for h, n in heads)
        return f"<div class=scroll><table><thead><tr>{top}</tr></thead><tbody>{''.join(rows)}</tbody></table></div>"

    out, best = [], r.get("best_set")
    if d := r.get("debt_first"):
        cost = f" It costs about {cur} {amount(d['interest_a_year'])} a year in interest." if "interest_a_year" in d else ""
        out.append(f"<p class=warn><b>Card debt comes first.</b>{cost} Rewards rarely make up for that.</p>")
    if best:
        names = " and ".join(best["cards"]) or "No card"
        head = f"{names}: about {cur} {amount(best['net_each_year'])} a year"
        lead = f"After fees, on {cur} {amount(r['yearly_spend'])} of yearly spending."
        if "gain_over_now" in r:
            lead += " That is the same as the cards held now." if not round(r["gain_over_now"]) else f" That is {cur} {amount(abs(r['gain_over_now']))} {'more' if r['gain_over_now'] >= 0 else 'less'} than the cards held now."
        weak = r["if_points_are_worth_25_percent_less"]
        lead += " The answer stays the same if points turn out to be worth 25% less." if weak["same_answer"] else f" If points are worth 25% less, the better choice is {' and '.join(weak['best_set']) or 'no card'}."
        rows = [f"<tr><td class={'pick' if c['in_best_set'] else 'other'}>{e(c['card'])}{' (chosen)' if c['in_best_set'] else ''}</td>{cell(c['annual_fee'])}{cell(c['rewards_if_only_card'] - c['spending_costs'])}"
                f"<td class=n>{amount(c['credits_counted']) + ' of ' + amount(c['credits_advertised']) if c['credits_advertised'] else 'None'}</td>{cell(c['perks_counted'])}{cell(c['net_if_only_card'])}{cell(c['breakeven_yearly_spend'])}</tr>" for c in r["cards"]]
        out.append(f"<h2>Each card on its own, {e(cur)} a year</h2>" + table([("Card", 0), ("Fee", 1), ("Rewards after costs", 1), ("Credits you would use", 1), ("Fees avoided", 1), ("Net", 1), ("Spend to break even", 1)], rows))
        if best["use"]:
            out.append("<h2>Which card to use</h2>" + table([("Spending", 0), ("Card", 0), (f"{e(cur)} a year", 1), ("Net rewards", 1)],
                       [f"<tr><td>{e(u['bucket'])}</td><td>{e(u['card'])}</td>{cell(u['spend'])}{cell(u['net_rewards'])}</tr>" for u in best["use"]]))
        if k := best["keep_off_these_cards"]:
            out.append(f"<p>Better paid another way, because no chosen card gains on it: {e(', '.join(x['bucket'] for x in k))}.</p>")
        if w := best["welcome_offers"]:
            out.append("<h2>Welcome offers</h2>" + "".join(f"<p>{e(x['card'])}: {'counted in the first year only' if x['counted'] else 'not counted, because normal spending would not reach it in time'} ({e(cur)} {amount(x['value'])}).</p>" for x in w))
    else:
        head, lead = "Is it worth using the points?", "Each choice, compared with paying cash."
    if red := r.get("redemptions"):
        out.append("<h2>Ways to use points</h2>" + table([("Choice", 0), ("Points", 1), ("Still to pay", 1), (f"Value per point, {e(cur)} \u00f7 100", 1), ("Better to", 0)],
                   [f"<tr><td>{e(x['name'])}</td>{cell(x['units_needed'])}{cell(x['fees_still_paid'])}<td class=n>{x['cents_per_unit']:.2f}</td><td>{e(x['better'])}</td></tr>" for x in red]))
    if v := r["to_verify"]:
        out.append(f"<h2>Check these before acting</h2><p>{len(v)} number{'s have' if len(v) > 1 else ' has'} no current source.</p>" + table([("Number", 0), ("Value used", 1), ("Status", 0)],
                   [f"<tr><td>{e(x['what'])}</td><td class=n>{x['value']:,g}</td><td>{e(x['status'])}{', from ' + e(x['as_of']) if x.get('as_of') else ''}</td></tr>" for x in v]))
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rewards plan</title><style>{CSS}</style></head><body><main>
<h1>{e(head)}</h1><p>{e(lead)}</p>{''.join(out)}<footer>{TRACK[r['track']]}. {e(r['note'])} Card terms change, so confirm them with the issuer before you apply, cancel or move points.</footer></main></body></html>"""
