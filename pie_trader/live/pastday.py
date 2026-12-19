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
from .options import MAX_RISK_PCT, MIN_RISK_PCT, NOT_RISEN, WRITERS_MINUTES, has_risen, implied_volatility, strikes_to_try, writers, writers_refuse
from .option_outcomes import InvalidPurchase, Purchase, follow
from .plan_eligibility import ONLY_ON_EXPIRY, eligibility
from .selector import WAIT, select

WARM_UP = dt.timedelta(days=120)
MINUTE = dt.timedelta(minutes=1)

def _buy(setup, contract: OptionContract, chart: dict) -> Purchase | str:
    """The purchase, or why this strike cannot be bought."""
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
    turn, last = max((t for t in chart if t <= setup.touched_at), default=None), chart.get(setup.found_at - MINUTE)
    if turn is None or last is None:
        return "its chart is too short to confirm"
    if not has_risen(chart[turn].close, last.close):
        return NOT_RISEN
    if risk > MAX_RISK_PCT:
        return f"the stop risks {risk:.1f}% of its price; the most allowed is {MAX_RISK_PCT:.0f}%"
    if risk < MIN_RISK_PCT:
        return f"the stop is only {risk:.1f}% away; ordinary movement would hit it"
    try:
        return Purchase(setup.id, contract.underlying, contract.opt, contract.strike, contract.expiry, UNDERLYINGS[contract.underlying].lot, setup.found_at, c.open, stop)
    except InvalidPurchase as e:
        return str(e)


def _writers(charts: dict, spot: float, at: dt.datetime):
    """From candles that ended by `at`."""
    last, then = at - MINUTE, at - MINUTE * (WRITERS_MINUTES + 1)
    first = dt.datetime.combine(at.date(), dt.time(9, 15))
    oi = lambda t: {k: c[t].oi for k, c in charts.items() if t in c}
    return writers(spot, oi(max(then, first)), oi(last))


def option_charts(store, symbol: str, day: dt.date) -> list[tuple[dt.date, dict]]:
    """The two nearest expiries with prices, each with (strike, type) → minute → candle."""
    charts = store.option_day(symbol, day)
    return [(e, {(k.strike, k.opt): v for k, v in charts.items() if k.expiry == e}) for e in sorted({k.expiry for k in charts if k.expiry >= day})[:2]]


def _option(setup, book: list) -> tuple[Purchase | None, dict]:
    """The option to buy, by the order and checks of OptionBook.pick, and what the card tells about the choice."""
    day, about = setup.found_at.date(), {"tried": []}
    for expiry, charts in book:
        today = expiry == day
        if today and not eligibility(setup, True)[ONLY_ON_EXPIRY].eligible:
            about["tried"].append("The option that ends today is only for 1:10, and there is no room for it.")
            continue
        seen = _writers(charts, setup.entry, setup.found_at)
        about |= {"pcr": seen and round(seen.pcr, 2), "writers": seen and round(seen.shift * 100, 1)}
        why = writers_refuse(seen, setup.side)
        if why:
            about["tried"].append(why)
        else:
            for k in strikes_to_try(setup, [k for k, side in charts if side == setup.side]):
                got = _buy(setup, OptionContract(setup.symbol, expiry, k, setup.side), charts[k, setup.side])
                if not isinstance(got, str):
                    return got, about
                about["tried"].append(f"{k:g} {setup.side}: {got}.")
            if len(about["tried"]) == 0:
                about["tried"].append("No strike in the money had a price.")
        if not today:
            break
    return None, about


def decide(symbol: str, setups: list, book: list, broken: dict, records: list[dict], strike: float | None = None, opt: str | None = None) -> list[dict]:
    """One day's setups in order: which are traded and with which plan, which are refused and why, and how each trade ended.
    The plan is the selector's, from `records` that had finished by then. `broken`: side → minutes of that day whose close
    broke the 3-minute trail. "purchase" and "decision" are objects for the caller, not for JSON."""
    trades, free_from, used = [], None, set()
    for s in setups:
        card = {"at": s.found_at.isoformat(), "side": s.side, "kind": s.kind, "score": s.score, "index": round(s.entry, 2),
                "index_stop": round(s.stop, 2), "pattern": (s.context or {}).get("pattern"), "evidence": s.evidence, "plays": s.plays}
        trades.append(card)
        part, bought, reason = session(s.found_at.time()), None, ""
        if not book:
            reason = "No option prices are stored for that day."
        elif free_from and s.found_at < free_from:
            reason = "An earlier trade was still open."
        elif part in used:
            reason = "This session already had its trade."
        else:
            bought, about = _option(s, book)
            card |= about
            reason = "" if bought else next(iter(about["tried"]), "No strike in the money had a price.")
        decision = select(s, records, bought, reason)
        card |= {"purchase": bought, "decision": decision}
        chart = bought and dict(book)[bought.expiry][bought.strike, bought.opt]
        if decision.selected_plan == WAIT:
            card["reason"] = decision.reason
        else:
            card |= {"option": bought.name, "expiry": bought.expiry.isoformat(), "trade": follow(bought, chart, decision.selected_plan, broken[s.side]),
                     "bigger": [follow(bought, chart, n, broken[s.side]) for n in s.plays if n != decision.selected_plan and not decision.expiry_day]}
            used.add(part)
            free_from = dt.datetime.fromisoformat(card["trade"]["ended"])
        if strike is not None and opt == s.side:
            mine = next(((e, c[strike, opt]) for e, c in book if (strike, opt) in c), None)
            if mine:
                got = _buy(s, OptionContract(symbol, mine[0], strike, opt), mine[1])
                plan = 10 if mine[0] == s.found_at.date() else 3 if decision.selected_plan == WAIT else decision.selected_plan
                card["yours"] = {"reason": got} if isinstance(got, str) else follow(got, mine[1], plan, broken[s.side])
    return trades


def plain(card: dict) -> dict:
    """A card of `decide` for JSON."""
    return {**{k: v for k, v in card.items() if k not in ("purchase", "decision")}, "selector": card["decision"].shown()}


def review(store, symbol: str, day: dt.date, strike: float | None = None, opt: str | None = None) -> dict:
    start = dt.datetime.combine(day, dt.time())
    candles = [c for c in store.candles(symbol, start - WARM_UP) if c.ts < start + dt.timedelta(days=1)]
    today = [c for c in candles if c.ts >= start]
    if not today:
        return {"error": f"No {symbol} prices are stored for {day:%d %b %Y}."}
    if candles[0].ts > start - dt.timedelta(days=40):
        return {"error": "At least 40 days of earlier prices are needed to find the direction of that day."}
    vix = Vix(store.candles("INDIA VIX", start))
    finder, setups, broken, refused = Finder(symbol, fii_dii=store.fii_dii(), vix=vix, fii_positions=store.fii_positions(), closes=store.official_closes(symbol)), [], {"CE": set(), "PE": set()}, Counter()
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
    book = option_charts(store, symbol, day)
    expiry = book[0][0] if book else None
    trades = [plain(c) for c in decide(symbol, setups, book, broken, store.option_evidence(symbol), strike, opt)]

    r2 = lambda x: None if x is None else round(x, 2)
    out = {"symbol": symbol, "day": day.isoformat(), "lot": lot, "expiry": expiry and expiry.isoformat(), "expiry_day": expiry == day,
           "side": plan.side(), "opening": plan.opening(), "bias": dict(finder.flow.bias), "quiet": plan.quiet,
           "open": r2(plan.open), "high": r2(plan.box[0]), "low": r2(plan.box[1]), "close": r2(today[-1].close),
           "yesterday": plan.before and [r2(x) for x in plan.before], "higher_high": r2(plan.higher_high), "lower_low": r2(plan.lower_low),
           "trades": trades, "result": sum(t["trade"]["result"] for t in trades if "trade" in t),
           "not_taken": dict(refused.most_common(5))}
    if strike is not None and opt:
        chart = next((c[strike, opt] for _, c in book if (strike, opt) in c), None)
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
            entry, risk = trade["entry"], trade["entry"] - trade["stop"]
            t |= {"entry": entry, "stop": round(entry - risk, 2), "targets": {str(n): round(entry + n * risk, 2) for n in t["plays"] if n >= trade["play"]},
                  # Not over yet: its last step is only the price of now.
                  "running": day == now.date() and dt.datetime.fromisoformat(trade["ended"]) > last + MINUTE * 2}
        out.append({**t, "expired_at": (found + VALID_FOR).isoformat(), "why_missed": card.get("reason") or "PIE Trader was not running at that time."})
    return {"day": day.isoformat(), "side": result["side"], "trades": out, "not_taken": result["not_taken"]}
