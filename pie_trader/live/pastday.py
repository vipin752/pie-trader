"""What PIE Trader would have done on a past day, on the option prices of that day.

The chart engine runs over the candles again and sees nothing later than the
minute it is in. Entries are at the next minute's opening price.
"""
from __future__ import annotations

import datetime as dt
from collections import Counter

from ..auto.options import UNDERLYINGS, OptionContract, bs_price
from .context import Vix, session
from .finder import Finder
from .options import MAX_RISK_PCT, MIN_RISK_PCT, WRITERS_MINUTES, implied_volatility, strikes_to_try, writers, writers_refuse
from .plays import DAY_END, LOTS, PLAYS, _Leg

WARM_UP = dt.timedelta(days=120)
CHARGES = 1.0    # ₹ per unit, buying and selling together: an estimate
MINUTE = dt.timedelta(minutes=1)


def follow(chart: dict, start: dt.datetime, entry: float, stop: float, play: int, lot: int, broken: set) -> dict:
    """The trade minute by minute. `chart`: minute → option candle. `broken`: minutes whose close broke the 3-minute trail."""
    leg, risk, lots = _Leg(PLAYS[play], play > 3), entry - stop, LOTS[play]
    at = lambda r: round(entry + r * risk, 2)
    steps, t, last = [{"at": start.isoformat(), "what": f"Buy {lots} lots", "price": entry}], start, entry
    while True:
        c = chart.get(t)
        if c:
            last = c.close
        over = t.time() >= DAY_END
        before, r = leg.next, lambda p: (p - entry) / risk
        # A gap below the stop sells at the opening price, not at the stop.
        if c and t > start and r(c.open) < leg.stop:
            done = leg._end(r(c.open), False)
        elif c or over:
            low, high, close = (c.low, c.high, c.close) if c else (last, last, last)
            done = leg.update(r(low), r(high), r(close), over, t in broken)
        else:
            done = None
        for price_r, share, to in PLAYS[play][before:leg.next]:
            sold = round(share * lots)
            steps.append({"at": t.isoformat(), "price": at(price_r),
                          "what": f"1:{price_r} reached. " + (f"Sell {sold} lot{'s' if sold > 1 else ''}, stop" if sold else "Stop") + " at " + ("the buying price" if to == 0 else f"1:{to}")})
        if done:
            left = round(leg.left * lots)
            why = f"Target 1:{play} reached" if done["hit"] else "End of the day" if over else \
                "The 3-minute trend broke" if leg.trails and t in broken and leg.exit > leg.stop else "Stop"
            steps.append({"at": t.isoformat(), "what": f"{why}. Sell the last {left} lot{'s' if left > 1 else ''}" if left < lots else f"{why}. Sell all {lots} lots",
                          "price": at(leg.exit)})
            units = lots * lot
            return {"play": play, "lots": lots, "units": units, "cost": round(entry * units), "risk": round(risk * units),
                    "result": round(((leg.booked + leg.left * leg.exit) * risk - CHARGES) * units), "r": done["r"], "hit": done["hit"],
                    "ended": (t + MINUTE).isoformat(), "steps": steps}
        t += MINUTE


def _buy(setup, contract: OptionContract, chart: dict) -> tuple[float, float] | str:
    """(entry, stop), or why this strike cannot be bought."""
    c = chart.get(setup.found_at)
    if c is None:
        return "no price at that minute"
    iv = implied_volatility(setup.entry, contract, setup.found_at, c.open)
    if iv is None:
        return "its price does not fit the index price"
    stop = bs_price(setup.stop, contract, setup.found_at, iv)
    if stop >= c.open:
        return "no room for a stop"
    risk = (c.open - stop) / c.open * 100
    if risk > MAX_RISK_PCT:
        return f"the stop risks {risk:.1f}% of its price; the most allowed is {MAX_RISK_PCT:.0f}%"
    if risk < MIN_RISK_PCT:
        return f"the stop is only {risk:.1f}% away; ordinary movement would hit it"
    return c.open, stop


def _writers(charts: dict, spot: float, at: dt.datetime):
    """From candles that ended by `at`."""
    last, then = at - MINUTE, at - MINUTE * (WRITERS_MINUTES + 1)
    first = dt.datetime.combine(at.date(), dt.time(9, 15))
    oi = lambda t: {k: c[t].oi for k, c in charts.items() if t in c}
    return writers(spot, oi(max(then, first)), oi(last))


def option_charts(store, symbol: str, day: dt.date) -> tuple[dict, dt.date | None]:
    """(strike, type) → minute → candle of the nearest expiry, and that expiry."""
    charts = store.option_day(symbol, day)
    expiry = min((k.expiry for k in charts if k.expiry >= day), default=None)
    return {(k.strike, k.opt): v for k, v in charts.items() if k.expiry == expiry}, expiry


def decide(symbol: str, setups: list, charts: dict, expiry: dt.date | None, broken: dict, strike: float | None = None, opt: str | None = None) -> list[dict]:
    """One day's setups in order: which are traded, which refused and why, and how each trade ended.
    `broken`: side → minutes of that day whose close broke the 3-minute trail."""
    contract = lambda k, side: OptionContract(symbol, expiry, k, side)

    lot, expiry_day = UNDERLYINGS[symbol].lot, bool(setups) and expiry == setups[0].found_at.date()
    main = 10 if expiry_day else 3
    trades, free_from, used = [], None, set()
    for s in setups:
        card = {"at": s.found_at.isoformat(), "side": s.side, "kind": s.kind, "score": s.score, "index": round(s.entry, 2),
                "index_stop": round(s.stop, 2), "pattern": (s.context or {}).get("pattern"), "evidence": s.evidence, "plays": s.plays}
        trades.append(card)
        if strike is not None and opt == s.side and (strike, opt) in charts:
            got = _buy(s, contract(strike, opt), charts[strike, opt])
            card["yours"] = {"reason": got} if isinstance(got, str) else follow(charts[strike, opt], s.found_at, *got, main, lot, broken[s.side])
        if not charts:
            card["reason"] = "No option prices are stored for that day."
            continue
        if free_from and s.found_at < free_from:
            card["reason"] = "An earlier trade was still open."
            continue
        part = session(s.found_at.time())
        if part in used:
            card["reason"] = "This session already had its trade."
            continue
        if expiry_day and 10 not in s.plays:
            card["reason"] = "Expiry day: only a 1:10 trade is allowed, and there was no room for one."
            continue
        seen = _writers(charts, s.entry, s.found_at)
        card |= {"pcr": seen and round(seen.pcr, 2), "writers": seen and round(seen.shift * 100, 1)}
        why = writers_refuse(seen, s.side)
        if why:
            card["reason"] = why
            continue
        for k in strikes_to_try(s, [k for k, side in charts if side == s.side]):
            got = _buy(s, contract(k, s.side), charts[k, s.side])
            if isinstance(got, str):
                card.setdefault("reason", f"{k:g} {s.side}: {got}.")
                continue
            card.pop("reason", None)
            # 1:3 for every client, 1:10 on expiry day; the bigger plays only where there was room for them.
            card |= {"option": f"{k:g} {s.side}", "trade": follow(charts[k, s.side], s.found_at, *got, main, lot, broken[s.side]),
                     "bigger": [follow(charts[k, s.side], s.found_at, *got, n, lot, broken[s.side]) for n in s.plays if n > 3 and n != main]}
            used.add(part)
            free_from = dt.datetime.fromisoformat(card["trade"]["ended"])
            break
        else:
            card.setdefault("reason", "No strike in the money had a price.")
    return trades


def review(store, symbol: str, day: dt.date, strike: float | None = None, opt: str | None = None) -> dict:
    start = dt.datetime.combine(day, dt.time())
    candles = [c for c in store.candles(symbol, start - WARM_UP) if c.ts < start + dt.timedelta(days=1)]
    today = [c for c in candles if c.ts >= start]
    if not today:
        return {"error": f"No {symbol} prices are stored for {day:%d %b %Y}."}
    if candles[0].ts > start - dt.timedelta(days=40):
        return {"error": "At least 40 days of earlier prices are needed to find the direction of that day."}
    vix = Vix(store.candles("INDIA VIX", start))
    finder, setups, broken, refused = Finder(symbol, fii_dii=store.fii_dii(), vix=vix, fii_positions=store.fii_positions()), [], {"CE": set(), "PE": set()}, Counter()
    for c in candles:
        if c.ts == today[0].ts:
            finder.why_not.clear()
        found = finder.on_candle(c)
        if c.ts >= start:
            setups += found
            for side in finder.broken:
                broken[side].add(c.ts)
    refused = finder.why_not
    plan, lot = finder.plan, UNDERLYINGS[symbol].lot
    charts, expiry = option_charts(store, symbol, day)
    expiry_day = expiry == day
    trades = decide(symbol, setups, charts, expiry, broken, strike, opt)

    r2 = lambda x: None if x is None else round(x, 2)
    out = {"symbol": symbol, "day": day.isoformat(), "lot": lot, "expiry": expiry and expiry.isoformat(), "expiry_day": expiry_day,
           "side": plan.side(), "opening": plan.opening(), "bias": dict(finder.flow.bias), "quiet": plan.quiet,
           "open": r2(plan.open), "high": r2(plan.box[0]), "low": r2(plan.box[1]), "close": r2(today[-1].close),
           "yesterday": plan.before and [r2(x) for x in plan.before], "higher_high": r2(plan.higher_high), "lower_low": r2(plan.lower_low),
           "trades": trades, "result": sum(t["trade"]["result"] for t in trades if "trade" in t),
           "not_taken": dict(refused.most_common(5))}
    if strike is not None and opt:
        chart = charts.get((strike, opt))
        out["strike"] = {"option": f"{strike:g} {opt}", "error": "No prices are stored for this strike on that day."} if not chart else \
            {"option": f"{strike:g} {opt}", **_hindsight(chart)}
    return out


def _hindsight(chart: dict) -> dict:
    """The biggest rise of that day. Nobody could know it in advance."""
    best, low, at = None, None, None
    rows = [chart[t] for t in sorted(chart)]
    for c in rows:
        if low is not None and (best is None or c.high - low > best[3] - best[1]):
            best = (at, low, c.ts, c.high)
        if low is None or c.low < low:
            low, at = c.low, c.ts
    return {"prices": [[c.ts.isoformat(), c.close] for c in rows],
            "biggest_rise": best and {"from_at": best[0].isoformat(), "from": best[1], "to_at": best[2].isoformat(), "to": best[3]}}


VALID_FOR = dt.timedelta(minutes=5)   # as in service.py: later than this, a setup is missed


def missed(store, symbol: str, now: dt.datetime) -> dict:
    """The last trading day's setups that expired and were not traded, with how each would have gone."""
    recent = store.candles(symbol, now - dt.timedelta(days=10))
    if not recent:
        return {"day": None, "trades": []}
    day, last = recent[-1].ts.date(), recent[-1].ts
    result = review(store, symbol, day)
    if "error" in result:
        return {"day": day.isoformat(), "trades": [], "error": result["error"]}
    live = {c["found_at"][:16]: c["card"] or {} for c in store.cards(symbol, day)}
    out = []
    for t in result["trades"]:
        found, card = dt.datetime.fromisoformat(t["at"]), live.get(t["at"][:16], {})
        if card.get("traded") or now < found + VALID_FOR:
            continue
        trade = t.get("trade")
        if trade:
            entry, risk = trade["steps"][0]["price"], trade["risk"] / trade["units"]
            t |= {"entry": entry, "stop": round(entry - risk, 2), "targets": {str(n): round(entry + n * risk, 2) for n in t["plays"] if n >= trade["play"]},
                  # Not over yet: its last step is only the price of now.
                  "running": day == now.date() and dt.datetime.fromisoformat(trade["ended"]) > last + MINUTE * 2}
        out.append({**t, "expired_at": (found + VALID_FOR).isoformat(), "why_missed": card.get("reason") or "PIE Trader was not running at that time."})
    return {"day": day.isoformat(), "side": result["side"], "trades": out, "not_taken": result["not_taken"]}
