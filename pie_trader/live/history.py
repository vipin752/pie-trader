"""Every setup of the past days, traded or refused, and any one of them again, minute by minute, on both charts.

One pass over the stored candles, oldest first. Each decision uses only what had
closed by its own minute; what came later is in the result and nowhere else.
Option prices are the stored ones. Where none are stored, that is said: they are
never worked out from NIFTY.
"""
from __future__ import annotations

import datetime as dt

from .context import Vix
from .execution_cost import charges
from .finder import Bars, Finder
from .liquidity import read_map
from .pastday import MINUTE, WARM_UP, decide, option_charts
from .pat import Pat
from .plays import DAY_END, PLAYS, Outcome
from .selector import select

STEPS = (1, 2, 3, 5, 6, 8, 10)
BREAK_EVEN = 0.05      # a result this close to nothing, in R, is neither a win nor a loss


def _walk(store, symbol: str, first: dt.date, last: dt.date | None = None):
    """(day, its setups, its trail breaks, setup id → the setups that had finished before it)."""
    start = dt.datetime.combine(first, dt.time())
    candles = [c for c in store.candles(symbol, start - WARM_UP) if last is None or c.ts.date() <= last]
    vix = Vix(store.candles("INDIA VIX", start - WARM_UP))
    finder = Finder(symbol, fii_dii=store.fii_dii(), vix=vix, fii_positions=store.fii_positions())
    running, finished, found, proof, broken, day = [], [], [], {}, {"CE": set(), "PE": set()}, None
    for c in candles:
        if c.ts.date() != day:
            if found:
                yield day, found, broken, {k: finished[:n] for k, n in proof.items()}
            day, found, proof, broken = c.ts.date(), [], {}, {"CE": set(), "PE": set()}
        new, still = finder.on_candle(c), []
        for o in running:
            result = o.update(c, finder.broken)
            finished.append((o.setup.score, result)) if result else still.append(o)
        running = still + [Outcome(s) for s in new]
        for side in finder.broken:
            broken[side].add(c.ts)
        if c.ts >= start:
            found += new
            for s in new:
                proof[s.id] = len(finished)
    if found:
        yield day, found, broken, {k: finished[:n] for k, n in proof.items()}


def _measure(chart: dict, at: dt.datetime, entry: float, stop: float) -> dict:
    """How far the option went for and against the trade before its first stop or the day's end, in R."""
    risk, best, worst, minutes, t = entry - stop, 0.0, 0.0, {}, at
    while t.time() < DAY_END:
        c = chart.get(t)
        if c:
            worst = min(worst, (c.low - entry) / risk)
            if c.low <= stop:
                break
            best = max(best, (c.high - entry) / risk)
            for n in STEPS:
                if best >= n:
                    minutes.setdefault(str(n), int((t - at).total_seconds() // 60))
        t += MINUTE
    return {"mfe": round(best, 2), "mae": round(worst, 2), "minutes_to": minutes}


def _card(setup, proof: list, card: dict, charts: dict, expiry) -> dict:
    """What the list needs of one decision."""
    c, trade = setup.context, card.get("trade")
    expiry_day = expiry == setup.found_at.date()
    out = {"at": card["at"], "side": setup.side, "kind": setup.kind, "score": setup.score, "option": card.get("option"), "expiry": expiry and expiry.isoformat(),
           "expiry_day": expiry_day, "session": c["session"], "mood": c["mood"], "quiet": setup.quiet, "charts": c["confidence"]["charts"],
           "pace": "quiet" if setup.quiet else "normal", "prices": bool(charts), "reason": card.get("reason"),
           "selector": select(setup, proof, expiry_day, "" if trade else card.get("reason") or "Not traded.")["plan"]}
    if not trade:
        return out | {"result": "REJECTED"}
    strike, opt = card["option"].split()
    entry, risk = trade["steps"][0]["price"], trade["risk"] / trade["units"]
    sales = [s for s in trade["steps"][1:] if "Sell" in s["what"]]
    cost = charges(entry * trade["units"], trade["result"] + trade["units"] + entry * trade["units"], len(sales) + 1)
    gross = trade["result"] + trade["units"]                       # `follow` takes one rupee a unit for charges
    net = round(gross - cost)
    r = round(net / (risk * trade["units"]), 2)
    return out | {"result": "WIN" if r > BREAK_EVEN else "LOSS" if r < -BREAK_EVEN else "BREAK EVEN", "plan": trade["play"], "lots": trade["lots"], "units": trade["units"],
                  "entry": entry, "stop": round(entry - risk, 2), "ended": trade["ended"], "gross": round(gross), "charges": cost, "net": net, "r": r,
                  "exits": len(sales), **_measure(charts[float(strike), opt], setup.found_at, entry, entry - risk)}


def trades(store, symbol: str, first: dt.date) -> dict:
    """Newest first."""
    out, priced, days = [], 0, 0
    for day, setups, broken, proof in _walk(store, symbol, first):
        charts, expiry = option_charts(store, symbol, day)
        days, priced = days + 1, priced + bool(charts)
        out += [_card(s, proof[s.id], c, charts, expiry) for s, c in zip(setups, decide(symbol, setups, charts, expiry, broken))]
    taken = [t for t in out if t["result"] != "REJECTED"]
    rs = [t["r"] for t in taken]
    curve = top = fall = 0.0
    for r in rs:
        curve += r
        top = max(top, curve)
        fall = max(fall, top - curve)
    mean = sum(rs) / len(rs) if rs else None
    half = 1.96 * (sum((r - mean) ** 2 for r in rs) / (len(rs) - 1) / len(rs)) ** 0.5 if len(rs) > 1 else None
    return {"symbol": symbol, "from": first.isoformat(), "days_with_setups": days, "days_with_prices": priced, "trades": out[::-1],
            "sum": {"taken": len(taken), "rejected": len(out) - len(taken), **{k: sum(t["result"] == v for t in taken) for k, v in (("wins", "WIN"), ("losses", "LOSS"), ("even", "BREAK EVEN"))},
                    "average_r": mean if mean is None else round(mean, 2), "range_r": half and round(half, 2), "net": sum(t["net"] for t in taken), "fall_r": round(fall, 2)}}


def _pat(candles: list, day: dt.date, until: dt.datetime) -> dict:
    """The owner's PAT script on the five-minute chart: marks of the day, and the blocks as they stood at the decision."""
    pat, bars, marks, blocks = Pat(), Bars(5), [], []
    for c in candles:
        for b in bars.add(c):
            known = b.ts + dt.timedelta(minutes=5)
            marks += [{"at": m.at.isoformat(), "known": known.isoformat(), "kind": m.kind, "side": m.side, "level": round(m.level, 2)} for m in pat.update(b) if b.ts.date() == day]
            if known <= until:
                blocks = [{"side": z.side, "top": round(z.top, 2), "bottom": round(z.bottom, 2), "since": z.since.isoformat()} for side in ("CE", "PE") for z in pat.shown(side)]
    return {"marks": marks, "blocks": blocks}


def replay(store, symbol: str, at: dt.datetime) -> dict:
    """One decision with both charts of its day. The page shows a candle or an event only once it had happened."""
    day = at.date()
    one = next((x for x in _walk(store, symbol, day, day) if x[0] == day), None)
    place = next((i for i, s in enumerate(one[1]) if s.found_at == at), None) if one else None
    if place is None:
        return {"error": "No setup was found at that minute."}
    _, setups, broken, proof = one
    charts, expiry = option_charts(store, symbol, day)
    s, card = setups[place], decide(symbol, setups, charts, expiry, broken)[place]
    candles = [c for c in store.candles(symbol, dt.datetime.combine(day, dt.time()) - dt.timedelta(days=65)) if c.ts.date() <= day]
    today, before = [c for c in candles if c.ts.date() == day], [c for c in candles if c.ts < at]
    then, whole = read_map(symbol, before, day), read_map(symbol, candles, day)
    rows = lambda cs: [[c.ts.isoformat(), round(c.open, 2), round(c.high, 2), round(c.low, 2), round(c.close, 2)] for c in cs]
    way = 1 if s.side == "CE" else -1
    trade, option = card.get("trade"), None
    if card.get("option"):
        strike, opt = card["option"].split()
        chart = charts[float(strike), opt]
        option = rows(sorted((c for c in chart.values()), key=lambda c: c.ts))
    plan = trade["play"] if trade else 3
    level = {c.ts: c.close for c in today}
    steps = [{**x, "index": level.get(dt.datetime.fromisoformat(x["at"]) - MINUTE, round(s.entry, 2))} for x in (trade or {}).get("steps", [])]
    return {
        "symbol": symbol, "day": day.isoformat(), "card": _card(s, proof[s.id], card, charts, expiry), "index": rows(today), "option": option,
        "missing": None if option else "No option prices are stored for that day." if not charts else "No option was bought, so there is no option chart.",
        "plan": {"entry": round(s.entry, 2), "stop": round(s.stop, 2), "targets": {str(n): round(s.entry + way * n * s.risk, 2) for n, *_ in PLAYS[plan] if n >= 2},
                 "note": "Targets on NIFTY are the same multiples of the stop. The trade itself follows the option's price."},
        "steps": steps, "events": [{**e, "known": (dt.datetime.fromisoformat(e["at"]) + dt.timedelta(minutes=5)).isoformat()} for e in whole["events"]],
        "levels": [x for x in then["levels"] if x["name"].startswith("Previous")], "zones": then["zones"][:4], "structure": then["structure"], "targets": then["targets"],
        "breaks": sorted((t + MINUTE).isoformat() for t in broken[s.side] if t >= at), "pat": _pat(candles, day, at),
        "decision": {"charts": {str(k): v for k, v in s.context["charts"].items()}, "confidence": s.context["confidence"], "score": s.score, "coverage": s.coverage,
                     "items": s.items(), "writers": card.get("writers"), "pcr": card.get("pcr"),
                     "selector": select(s, proof[s.id], expiry == day, "" if trade else card.get("reason") or "Not traded.")}}
