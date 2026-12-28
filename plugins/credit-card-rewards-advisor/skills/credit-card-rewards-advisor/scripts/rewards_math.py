#!/usr/bin/env python3
"""Routing, questions and sums for credit card rewards. Never goes online and knows no card terms: every number comes from the case file."""
import argparse, datetime, itertools, json, math, pathlib, re, sys

SCHEMA = pathlib.Path(__file__).parent.parent / "references" / "intake-schema.json"
US = {"US", "PR", "VI", "GU", "AS", "MP"}
MAX_CARDS, STALE_DAYS, EPS = 8, 90, 1e-9
PERIODS = {"month": 12, "quarter": 4, "year": 1}
LIMITS = "Decision support from the numbers supplied. Not financial, legal or tax advice."
QUESTIONS = [
    ("where", "Which country do you live in, where are your cards issued (or where could you get one), and which currency do you mostly spend in?"),
    ("pays_in_full", "Do you pay every card in full each month, or carry a balance?"),
    ("spend", "Roughly what do you spend in a year, or a month, on your biggest categories, and how much of it is abroad or in another currency?"),
    ("goal", "What do you want most: cash back, travel, or lower fees?"),
    ("existing_cards", "Which cards do you have now, and do you hold any points or miles?"),
    ("timeline", "Is there a trip or date you are working towards, and where to?"),
    ("risk", "How many new cards would you be happy to open this year, and are you applying for a mortgage or other big loan soon?"),
]


class Problem(Exception):
    pass


# Intake

def validate(value, rule, where="profile"):
    kinds = {"object": dict, "array": list, "string": str, "boolean": bool, "integer": int, "number": (int, float)}
    want = rule.get("type")
    want = [want] if isinstance(want, str) else want or []
    if want and not any(isinstance(value, kinds[k]) and (k == "boolean" or not isinstance(value, bool)) for k in want):
        raise Problem(f"{where} should be: {' or '.join(want)}.")
    if "enum" in rule and not any(value == x and type(value) is type(x) for x in rule["enum"]):
        raise Problem(f"{where} should be one of: {', '.join(json.dumps(x) for x in rule['enum'])}.")
    if isinstance(value, dict):
        for k in rule.get("required", []):
            if k not in value:
                raise Problem(f"{where} needs {k}.")
        for k, v in value.items():
            if k not in rule.get("properties", {}):
                raise Problem(f"{where}.{k} is not a field in intake-schema.json.")
            validate(v, rule["properties"][k], f"{where}.{k}")
    elif isinstance(value, list):
        if len(value) < rule.get("minItems", 0):
            raise Problem(f"{where} is empty. Leave it out until it is known.")
        for n, v in enumerate(value):
            validate(v, rule.get("items", {}), f"{where}[{n}]")
    elif isinstance(value, str):
        if "pattern" in rule and not re.search(rule["pattern"], value):
            raise Problem(f"{where} is not in the expected form: {rule.get('description', rule['pattern'])}")
        if re.search(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)", value):
            raise Problem(f"{where} may hold a card number. Remove it: this never needs one.")
    elif not isinstance(value, bool):
        if not math.isfinite(value) or value < rule.get("minimum", -math.inf):
            raise Problem(f"{where} is not a usable number.")


def route(p):
    """us, global or hybrid, or None when there is not enough to tell."""
    if not p.get("residence") or not p.get("card_countries") or not p.get("home_currency"):
        return None
    inside = {c in US for c in [p["residence"], *p["card_countries"]]} | {p["home_currency"] == "USD"}
    if inside == {True}:
        return "us"
    # Some places outside the US use dollars, so the currency alone does not bring in the US track.
    if not any(c in US for c in [p["residence"], *p["card_countries"]]):
        return "global"
    return "hybrid"


def intake(p):
    validate(p, json.loads(SCHEMA.read_text("utf-8")))
    risk = p.get("risk", {})
    missing = [k for k, _ in QUESTIONS if (
        route(p) is None if k == "where" else
        (p.get("goal") in ("travel", "mixed") and not (p.get("timeline") or p.get("trip"))) if k == "timeline" else
        "max_new_cards" not in risk and "loan_soon" not in risk if k == "risk" else k not in p)]
    needed = [k for k in missing if k != "risk"]
    said_no = [k for k in ("pays_in_full", "goal", "timeline") if p.get(k) == "declined"] + ["loan_soon"] * (risk.get("loan_soon") == "declined")
    r = {"track": route(p), "ready": not needed, "ask_now": [q for k, q in QUESTIONS if k in missing][:3] if needed else [],
         "ask_if_useful": [q for k, q in QUESTIONS if k in missing] if not needed else [], "still_missing": missing,
         "treat_as_assumption": said_no}
    r["read"] = {"us": ["references/us-track.md"], "global": ["references/global-track.md"],
                 "hybrid": ["references/us-track.md", "references/global-track.md"]}.get(r["track"], [])
    if p.get("pays_in_full") is False or p.get("carried_debt", {}).get("amount"):
        r["debt_first"] = "They carry card debt. Lead with paying it down: interest usually costs far more than rewards bring in."
    return r


# Numbers from the case file

class Facts:
    """Reads issuer and program numbers, and remembers how well each is supported."""
    def __init__(self, today):
        self.today, self.log = today, {}

    def num(self, x, where, default=None):
        if x is None:
            if default is None:
                raise Problem(f"{where} is missing. Look it up, or leave this card out.")
            return default
        src, day, value = None, None, x
        if isinstance(x, dict):
            if set(x) - {"value", "source", "as_of"}:
                raise Problem(f"{where} takes only value, source and as_of.")
            value, src, day = x.get("value"), x.get("source"), x.get("as_of")
        value = plain(value, where)
        status = "unverified"
        if src == "user":
            status = "from the person"
        elif src == "estimate":
            status = "estimate"
        elif isinstance(src, str) and re.match(r"https?://\S+$", src) and day:
            try:
                age = (self.today - datetime.date.fromisoformat(day)).days
            except (TypeError, ValueError):
                raise Problem(f"{where}: as_of should be a date such as 2026-12-28.")
            if age < 0:
                raise Problem(f"{where}: as_of is in the future.")
            status = "sourced" if age <= STALE_DAYS else "stale"
        self.log[where] = {"what": where, "value": value, "status": status, **({"source": src} if src else {}), **({"as_of": day} if day else {})}
        return value


def plain(v, where):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
        raise Problem(f"{where} should be a number that is zero or more.")
    return float(v)


def only(d, allowed, where):
    if not isinstance(d, dict):
        raise Problem(f"{where} should be an object.")
    if bad := set(d) - set(allowed.split()):
        raise Problem(f"{where} has unknown fields: {', '.join(sorted(bad))}.")
    return d


def listed(d, key, where):
    v = d.get(key, [])
    if not isinstance(v, list):
        raise Problem(f"{where}.{key} should be a list.")
    return v


class Rates:
    def __init__(self, table, home, facts):
        self.home, self.table, self.facts = home, table, facts

    def to_home(self, cur):
        if cur == self.home:
            return 1.0
        rate = self.facts.num(self.table.get(cur), f"fx {cur} (1 {cur} in {self.home})")
        if not rate:
            raise Problem(f"fx {cur} cannot be zero.")
        return rate


def read_card(c, buckets, fx, facts):
    only(c, "name status keep currency kind unit_value annual_fee first_year_fee fx_fee_pct funding_pct base earn excluded credits perks bonus min_monthly_spend", "card")
    name = c.get("name")
    if not isinstance(name, str) or not name.strip():
        raise Problem("Every card needs a name.")
    if c.get("status") not in ("held", "candidate"):
        raise Problem(f"{name}: status should be held or candidate.")
    kind = c.get("kind", "points")
    if kind not in ("points", "cash"):
        raise Problem(f"{name}: kind should be points or cash.")
    cur = c.get("currency", fx.home)
    rate = fx.to_home(cur)
    get = lambda key, default=None: facts.num(c.get(key), f"{name}: {key}", default)
    unit = get("unit_value", 1.0 if kind == "cash" else None) * rate
    fee = get("annual_fee") * rate
    out = {"name": name, "held": c["status"] == "held", "keep": c.get("keep") is True, "kind": kind, "unit": unit, "fee": fee,
           "first_fee": get("first_year_fee", fee / rate) * rate, "min": get("min_monthly_spend", 0.0) * 12 * rate, "tiers": []}
    names = [b["bucket"] for b in buckets]
    excluded = c.get("excluded", [])
    foreign = any(b["currency"] != cur for b in buckets if b["bucket"] not in excluded)
    out["fx_pct"] = get("fx_fee_pct", None if foreign else 0.0)
    funding = get("funding_pct", None if cur != fx.home else 0.0)
    rows = listed(c, "earn", name) + ([{**c["base"], "buckets": names, "_base": True}] if c.get("base") else [])
    if not rows:
        raise Problem(f"{name} needs base or earn.")
    for n, e in enumerate(rows):
        label = f"{name}: " + ("base" if e.get("_base") else f"earn {n + 1}")
        only(e, "buckets units per cap cap_period surcharge_pct _base", label)
        for b in list(e.get("buckets") or []) + list(excluded):
            if b not in names:
                raise Problem(f"{label}: there is no spending bucket called {b!r}.")
        per = e.get("per", 1)  # part of the rate, so a plain number is fine
        per = facts.num(per, f"{label} per") if isinstance(per, dict) else plain(per, f"{label} per")
        if not per or e.get("cap_period", "year") not in PERIODS:
            raise Problem(f"{label}: per cannot be zero, and cap_period should be month, quarter or year.")
        gain = facts.num(e.get("units"), f"{label} units") / per / rate * unit
        cap = facts.num(e.get("cap"), f"{label} cap", math.inf) * PERIODS[e.get("cap_period", "year")] * rate
        extra = facts.num(e.get("surcharge_pct"), f"{label} surcharge_pct", 0.0)
        worth = {}
        for i, b in enumerate(buckets):
            if b["bucket"] in e["buckets"] and b["bucket"] not in excluded:
                worth[i] = (gain, (out["fx_pct"] * (b["currency"] != cur) + funding * (cur != fx.home) + extra) / 100)
        out["tiers"].append({"cap": cap, "worth": worth})
    out["credits"] = []
    for n, k in enumerate(listed(c, "credits", name)):
        only(k, "name face would_pay", f"{name}: credit {n + 1}")
        face = facts.num(k.get("face"), f"{name}: credit {k.get('name', n + 1)}") * rate
        used = plain(k["would_pay"], f"{name}: would_pay") * rate if "would_pay" in k else 0.0
        out["credits"].append({"name": k.get("name", ""), "face": face, "counted": min(face, used), "asked": "would_pay" in k})
    out["perks"] = {}
    for k in listed(c, "perks", name):
        only(k, "name times saves_each", f"{name}: perk")
        saved = plain(k.get("times"), f"{name}: perk times") * facts.num(k.get("saves_each"), f"{name}: perk {k.get('name')}") * rate
        out["perks"][str(k.get("name")).strip().lower()] = saved
    if b := c.get("bonus"):
        only(b, "units spend months", f"{name}: bonus")
        out["bonus"] = {"value": facts.num(b.get("units"), f"{name}: bonus units") * unit, "spend": facts.num(b.get("spend"), f"{name}: bonus spend") * rate,
                        "months": facts.num(b.get("months"), f"{name}: bonus months")}
        if not out["bonus"]["months"]:
            raise Problem(f"{name}: bonus months cannot be zero.")
    return out


# Sums

def allocate(cards, spend, scale=1.0, points=1.0):
    """Best split of spending over the cards, allowing for caps that several buckets share. Returns {(card, bucket): [spend, rewards, costs]}."""
    tiers = [(c, t) for c in range(len(cards)) for t in cards[c]["tiers"]]
    nb = len(spend)
    source, sink = nb + len(tiers), nb + len(tiers) + 1
    edges, graph = [], [[] for _ in range(sink + 1)]

    def join(a, b, room, gain):
        graph[a].append(len(edges)); edges.append([b, room, gain])
        graph[b].append(len(edges)); edges.append([a, 0.0, -gain])

    for i, s in enumerate(spend):
        join(source, i, s * scale, 0.0)
        join(i, sink, math.inf, 0.0)  # or leave it off these cards
    links = {}
    for n, (c, t) in enumerate(tiers):
        join(nb + n, sink, t["cap"], 0.0)
        for i, (gain, cost) in t["worth"].items():
            gain *= points if cards[c]["kind"] == "points" else 1
            if gain - cost > EPS:
                links[len(edges)] = (c, i, gain, cost)
                join(i, nb + n, math.inf, gain - cost)
    while True:  # send spending along the most valuable route until none is left
        best, came = [-math.inf] * (sink + 1), [None] * (sink + 1)
        best[source] = 0.0
        moved = True
        while moved:
            moved = False
            for a in range(sink + 1):
                if best[a] > -math.inf:
                    for k in graph[a]:
                        b, room, gain = edges[k]
                        if room > EPS and best[a] + gain > best[b] + EPS:
                            best[b], came[b], moved = best[a] + gain, k, True
        if best[sink] == -math.inf:
            break
        path, n = [], sink
        while n != source:
            path.append(came[n])
            n = edges[came[n] ^ 1][0]
        push = min(edges[k][1] for k in path)
        for k in path:
            edges[k][1] -= push
            edges[k ^ 1][1] += push
    out = {}
    for k, (c, i, gain, cost) in links.items():
        if (used := edges[k ^ 1][1]) > 1e-6:
            row = out.setdefault((c, i), [0.0, 0.0, 0.0])
            row[0] += used; row[1] += used * gain; row[2] += used * cost
    return out


def fixed(cards):
    """Credits and perks for a set. The same perk on two cards counts once."""
    perks = {}
    for c in cards:
        for k, v in c["perks"].items():
            perks[k] = max(v, perks.get(k, 0))
    return sum(k["counted"] for c in cards for k in c["credits"]), sum(perks.values())


def value(cards, spend, points=1.0):
    split = allocate(cards, spend, points=points)
    rows, short = [], []
    for n, c in enumerate(cards):
        mine = [v for (k, _), v in split.items() if k == n]
        put = sum(v[0] for v in mine)
        got, cost = sum(v[1] for v in mine), sum(v[2] for v in mine)
        if put + 1e-6 < c["min"]:
            short.append(c["name"])  # too little spending to earn, so count no rewards
            got = 0.0
        rows.append({"card": c["name"], "spend": put, "rewards": got, "spending_costs": cost, "fee": c["fee"]})
    credits, perks = fixed(cards)
    net = sum(r["rewards"] - r["spending_costs"] - r["fee"] for r in rows) + credits + perks
    return {"net": net, "credits": credits, "perks": perks, "rows": rows, "split": split, "below_minimum": short}


def breakeven(card, spend, baseline):
    """Yearly spending, at the same mix, where the card first beats the no-fee alternative. None if it never does."""
    credits, perks = fixed([card])
    hurdle = card["fee"] - credits - perks
    total = sum(spend)
    if hurdle <= 0:
        return 0.0
    if not total:
        return None
    def ahead(s):
        return sum(v[1] - v[2] for v in allocate([card], spend, s).values()) - baseline * total * s - hurdle
    low, high = 0.0, 1000.0
    for _ in range(80):  # the lead rises then falls as caps bite, so find its peak first
        a, b = low + (high - low) / 3, high - (high - low) / 3
        low, high = (a, high) if ahead(a) < ahead(b) else (low, b)
    if ahead(high) < 0:
        return None
    low = 0.0
    for _ in range(60):
        mid = (low + high) / 2
        low, high = (mid, high) if ahead(mid) < 0 else (low, mid)
    return max(high * total, card["min"])


def bonuses(cards, spend):
    """Welcome offers that normal spending can reach, taking one card after another within a year."""
    month, used, got, notes = sum(spend) / 12, 0.0, 0.0, []
    for c in sorted((c for c in cards if c.get("bonus") and not c["held"]), key=lambda c: -c["bonus"]["value"]):
        b = c["bonus"]
        need = b["spend"] / month if month else math.inf
        ok = need <= b["months"] + EPS and used + need <= 12 + EPS
        if ok:
            used, got = used + need, got + b["value"]
        notes.append({"card": c["name"], "counted": ok, "value": b["value"], "spend_needed": b["spend"], "normal_spend_in_window": month * b["months"]})
    return got, notes


def best_set(cards, spend, max_new, max_fees, points=1.0):
    top = None
    for size in range(len(cards) + 1):
        for some in itertools.combinations(cards, size):
            new = sum(not c["held"] for c in some)
            if new > max_new or sum(c["fee"] for c in some) > max_fees + EPS or any(c["keep"] and c not in some for c in cards):
                continue
            v = value(list(some), spend, points)
            rank = (round(v["net"], 2), -new, -size)
            if top is None or rank > top[0]:
                top = (rank, list(some), v)
    if top is None:
        raise Problem("No set of cards fits the limits on fees and new cards. Check keep, max_total_fees and max_new_cards.")
    return top[1], top[2]


def redemptions(items, fx, facts):
    out = []
    for r in items:
        only(r, "name currency cash_price would_pay units fees units_missed cash_out_value transfer_ratio transfer_bonus_pct transfer_step", "redemption")
        name = r.get("name") or "Redemption"
        rate = fx.to_home(r.get("currency", fx.home))
        get = lambda k, d=None: facts.num(r.get(k), f"{name}: {k}", d)
        price, fees = get("cash_price") * rate, get("fees", 0.0) * rate
        worth = min(price, plain(r["would_pay"], f"{name}: would_pay") * rate) if "would_pay" in r else price
        units, ratio, step = get("units"), get("transfer_ratio", 1.0), get("transfer_step", 0.0)
        if not units or not ratio:
            raise Problem(f"{name}: units and transfer_ratio cannot be zero.")
        need = units / (ratio * (1 + get("transfer_bonus_pct", 0.0) / 100))
        if step:
            need = math.ceil(need / step - 1e-9) * step
        floor = get("cash_out_value", 0.0) * rate
        each = (worth - fees) / (need + get("units_missed", 0.0))
        out.append({"name": name, "units_needed": round(need, 2), "cash_price": round(price, 2), "worth_to_them": round(worth, 2), "fees_still_paid": round(fees, 2),
                    "value_per_unit": round(each, 5), "cents_per_unit": round(each * 100, 3), "cash_out_cents_per_unit": round(floor * 100, 3),
                    "gain_over_cash_out": round(worth - fees - need * floor, 2),
                    "better": "pay cash" if each <= 0 else "unknown until cash_out_value is given" if not floor else "about the same" if abs(each / floor - 1) < 0.05 else "redeem" if each > floor else "cash out",
                    "counted_at_less_than_price": worth < price})
    return sorted(out, key=lambda x: -x["value_per_unit"])


def money(d):
    return {k: round(v, 2) if isinstance(v, float) else v for k, v in d.items()}


def plan(case, today=None):
    only(case, "profile baseline_pct fx cards redemptions", "case")
    p = case.get("profile", {})
    gate = intake(p)
    if not gate["track"] or not p.get("spend"):
        raise Problem("Ask first. Still needed: " + " ".join(gate["ask_now"]))
    facts = Facts(today or datetime.date.today())
    fx = Rates(only(case.get("fx", {}), " ".join(case.get("fx", {})), "fx"), p["home_currency"], facts)
    buckets = [{**b, "currency": b.get("currency", fx.home)} for b in p["spend"]]
    if len({b["bucket"] for b in buckets}) < len(buckets):
        raise Problem("Two spending buckets share a name.")
    spend = [b["annual"] * fx.to_home(b["currency"]) for b in buckets]
    raw = listed(case, "cards", "case")
    if len(raw) > MAX_CARDS:
        raise Problem(f"Compare at most {MAX_CARDS} cards at once. Drop the weakest first.")
    cards = [read_card(c, buckets, fx, facts) for c in raw]
    if len({c["name"] for c in cards}) < len(cards):
        raise Problem("Two cards share a name.")
    baseline = facts.num(case.get("baseline_pct"), "baseline_pct (no-fee alternative)", 0.0) / 100
    risk = p.get("risk", {})
    limits = (risk.get("max_new_cards", 2), risk.get("max_total_fees", math.inf))
    out = {"track": gate["track"], "currency": fx.home, "yearly_spend": round(sum(spend), 2), "ready": gate["ready"]}
    if "debt_first" in gate:
        debt = p.get("carried_debt", {})
        out["debt_first"] = {"note": gate["debt_first"], **({"interest_a_year": round(debt["amount"] * debt["interest_pct"] / 100, 2)} if "interest_pct" in debt else {})}
    if not gate["ready"]:
        out["ask_now"] = gate["ask_now"]
    if cards:
        chosen, v = best_set(cards, spend, *limits)
        held = [c for c in cards if c["held"]]
        out["cards"] = []
        for c in cards:
            alone, (credits, perks) = value([c], spend), fixed([c])
            row = {"card": c["name"], "status": "held" if c["held"] else "candidate", "annual_fee": c["fee"], "rewards_if_only_card": alone["rows"][0]["rewards"],
                   "spending_costs": alone["rows"][0]["spending_costs"], "credits_advertised": sum((k["face"] for k in c["credits"]), 0.0), "credits_counted": credits,
                   "perks_counted": perks, "net_if_only_card": alone["net"], "ahead_of_no_fee_alternative": alone["net"] - baseline * sum(spend),
                   "breakeven_yearly_spend": breakeven(c, spend, baseline), "in_best_set": c in chosen}
            if c in chosen:
                rest = [x for x in chosen if x is not c]
                row["lost_if_dropped"] = v["net"] - value(rest, spend)["net"]
            out["cards"].append(money(row))
        got, notes = bonuses(chosen, spend)
        saved = sum(c["fee"] - c["first_fee"] for c in chosen if not c["held"])
        out["best_set"] = money({"cards": [c["name"] for c in chosen], "net_each_year": v["net"], "first_year_net": v["net"] + got + saved,
                                 "rewards": sum((r["rewards"] for r in v["rows"]), 0.0), "spending_costs": sum((r["spending_costs"] for r in v["rows"]), 0.0),
                                 "fees": sum((c["fee"] for c in chosen), 0.0), "credits_counted": float(v["credits"]), "perks_counted": float(v["perks"])})
        out["best_set"]["use"] = [{"bucket": buckets[i]["bucket"], "card": chosen[n]["name"], "spend": round(x[0], 2), "net_rewards": round(x[1] - x[2], 2)}
                                  for (n, i), x in sorted(v["split"].items(), key=lambda kv: (kv[0][1], -kv[1][0]))]
        left = [s - sum(x[0] for (_, i), x in v["split"].items() if i == n) for n, s in enumerate(spend)]
        out["best_set"]["keep_off_these_cards"] = [{"bucket": buckets[n]["bucket"], "spend": round(x, 2)} for n, x in enumerate(left) if x > 0.005]
        out["best_set"]["welcome_offers"] = [money(n) for n in notes]
        if held:
            out["cards_they_hold_now"] = round(value(held, spend)["net"], 2)
            out["gain_over_now"] = round(v["net"] - out["cards_they_hold_now"], 2)
        weak, w = best_set(cards, spend, *limits, points=0.75)
        out["if_points_are_worth_25_percent_less"] = {"best_set": [c["name"] for c in weak], "net_each_year": round(w["net"], 2), "same_answer": weak == chosen}
        if short := v["below_minimum"]:
            out["below_minimum_spend"] = short
        if ask := [f"{c['name']}: {k['name']}" for c in cards for k in c["credits"] if not k["asked"]]:
            out["credits_counted_as_zero_until_asked"] = ask
    if items := listed(case, "redemptions", "case"):
        out["redemptions"] = redemptions(items, fx, facts)
    log = list(facts.log.values())
    out["to_verify"] = [x for x in log if x["status"] in ("unverified", "stale")]
    out["estimates"] = [x for x in log if x["status"] in ("estimate", "from the person")]
    out["sourced"] = [x for x in log if x["status"] == "sourced"]
    out["note"] = LIMITS
    return out


# Check a draft against the sums

def numbers(x):
    if isinstance(x, dict):
        for v in x.values():
            yield from numbers(v)
    elif isinstance(x, list):
        for v in x:
            yield from numbers(v)
    elif isinstance(x, (int, float)) and not isinstance(x, bool):
        yield float(x)


FIGURE = re.compile(r"(?P<pre>(?:[A-Z]{0,3}[$€£¥₹₦₵₱₩]|\b[A-Z]{3})\s?)?(?P<n>\d[\d,]*(?:\.\d+)?)(?P<k>[kK]\b)?(?P<post>\s?(?:%|percent\b|cents?\b|points?\b|miles?\b|units?\b|[A-Z]{3}\b|[x×]\b))?")


def check(case, draft, today=None):
    """Figures in a draft that are in neither the case nor the sums, and other things that must be put right before sending."""
    result = plan(case, today)
    known = list(numbers(case)) + list(numbers(result))
    text = re.sub(r"https?://\S+|\b\d{4}-\d{2}(?:-\d{2})?\b", " ", draft)
    strange = []
    for m in FIGURE.finditer(text):
        if not (m["pre"] or m["post"]):
            continue
        n = float(m["n"].replace(",", "")) * (1000 if m["k"] else 1)
        places = len(m["n"].partition(".")[2])
        slack = 500 if m["k"] else 0.5 * 10 ** -places
        if not any(abs(abs(k) - n) <= slack + 1e-9 for k in known):
            strange.append(m[0].strip())
    fix = []
    if strange:
        fix.append("These figures are not in the case file or the sums: " + ", ".join(dict.fromkeys(strange)))
    if not re.search(r"(?i)not (?:\w+ ){0,3}(?:financial|legal|tax)", draft):
        fix.append("Say that this is not financial, legal or tax advice.")
    if result["to_verify"] and not re.search(r"(?i)unverified|not verified|(?:confirm|check|verify) (?:\w+ ){0,6}(?:with|on|before|at)\b", draft):
        fix.append("Say which numbers are unverified: " + "; ".join(x["what"] for x in result["to_verify"]))
    if "debt_first" in result and not re.search(r"(?i)\b(?:interest|debt|balance)\b", draft):
        fix.append("They carry card debt. Say to deal with that first.")
    if m := re.search(r"(?i)\bguaranteed?\b|\byou will (?:be|get) approved\b|\brisk[- ]free\b", draft):
        fix.append(f"Take out the promise: “{m[0]}”.")
    return {"ok": not fix, "track": result["track"], "fix": fix, "note": "This checks figures and wording, not whether a source really says what the case file claims."}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="do", required=True)
    for name, about in (("intake", "track, and what to ask next"), ("plan", "all the sums"), ("check", "compare a draft answer with the sums")):
        s = sub.add_parser(name, help=about)
        s.add_argument("case", help="case file (JSON)")
        if name == "plan":
            s.add_argument("--out", help="also write an HTML summary here")
        if name == "check":
            s.add_argument("draft", help="the draft answer, as text or Markdown")
    a = ap.parse_args()
    try:
        case = json.loads(pathlib.Path(a.case).read_text("utf-8"))
        if not isinstance(case, dict):
            raise Problem("The case file should be a JSON object.")
        if a.do == "intake":
            r = intake(case.get("profile", {}))
        elif a.do == "plan":
            r = plan(case)
            if a.out:
                import page
                pathlib.Path(a.out).write_text(page.page(r), "utf-8")
        else:
            r = check(case, pathlib.Path(a.draft).read_text("utf-8"))
    except (Problem, OSError, ValueError) as err:
        sys.exit(f"Error: {err}")
    print(json.dumps(r, indent=1, ensure_ascii=False))
    if a.do == "check" and not r["ok"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
