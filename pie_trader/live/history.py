"""Every setup of the past days, traded or refused, and any one of them again, minute by minute, on both charts.

One pass over the stored candles, oldest first. Each decision uses only what had
closed by its own minute; what came later is in the result and nowhere else.
Option prices are the stored ones. Where none are stored, that is said: they are
never worked out from NIFTY.
"""
from __future__ import annotations

import datetime as dt

from ..auto.options import OptionContract
from .context import Vix
from .finder import Bars, Finder
from .limits import with_limits
from .liquidity import read_map
from .options import implied_volatility
from .pastday import MINUTE, WARM_UP, decide, option_charts
from .pat import Pat
from .option_outcomes import excursion, record, word
from .plays import PLAYS

OLD_ENOUGH = dt.timedelta(days=40)     # earlier candles that the direction of a day needs


def _walk(store, symbol: str, first: dt.date | None, last: dt.date | None = None):
    """(day, its setups, its trail breaks), oldest first. Without `first`: every stored day after the warm-up."""
    start = first and dt.datetime.combine(first, dt.time())
    candles = [c for c in store.candles(symbol, start and start - WARM_UP) if last is None or c.ts.date() <= last]
    if not candles:
        return
    start = start or candles[0].ts + OLD_ENOUGH
    vix = Vix(store.candles("INDIA VIX", candles[0].ts))
    finder = Finder(symbol, fii_dii=store.fii_dii(), vix=vix, fii_positions=store.fii_positions(), closes=store.official_closes(symbol))
    found, broken, day = [], {"CE": set(), "PE": set()}, None
    for c in candles:
        if c.ts.date() != day:
            if found:
                yield day, found, broken
            day, found, broken = c.ts.date(), [], {"CE": set(), "PE": set()}
        new = finder.on_candle(c)
        for side in finder.broken:
            broken[side].add(c.ts)
        if c.ts >= start:
            found += new
    if found:
        yield day, found, broken


def _line(setup, card: dict, book: list) -> dict:
    """What the list needs of one decision."""
    c, trade, bought, decision = setup.context, card.get("trade"), card["purchase"], card["decision"]
    out = {"at": card["at"], "side": setup.side, "kind": setup.kind, "score": setup.score, "option": card.get("option"), "expiry": bought and bought.expiry.isoformat(),
           "expiry_day": decision.expiry_day, "session": c["session"], "mood": c["mood"], "quiet": setup.quiet, "charts": c["confidence"]["charts"],
           "pace": "quiet" if setup.quiet else "normal", "prices": bool(book), "reason": card.get("reason"), "selector": decision.selected_plan, "evidence": decision.evidence["trades"]}
    if not trade:
        return out | {"result": "REJECTED"}
    return out | {"result": word(trade["r"]), "plan": trade["play"], **{k: trade[k] for k in ("lots", "units", "entry", "stop", "ended", "gross", "charges", "r", "gross_r", "missing", "how")},
                  "net": trade["result"], "exits": trade["orders"] - 1, **excursion(bought, dict(book)[bought.expiry][bought.strike, bought.opt])}


def _iv(setup, p) -> float | None:
    """Volatility in the price that was paid, in percent."""
    iv = implied_volatility(setup.entry, OptionContract(p.underlying, p.expiry, p.strike, p.opt), p.at, p.entry)
    return iv and round(iv * 100, 1)


def run(store, symbol: str) -> dict:
    """Every stored day once, oldest first. Each decision sees only the option trades that had finished before it."""
    lines, records, days = [], [], []
    for day, setups, broken in _walk(store, symbol, None):
        book = option_charts(store, symbol, day)
        days.append({"day": day.isoformat(), "prices": bool(book)})
        for s, card in zip(setups, decide(symbol, setups, book, broken, records)):
            lines.append(_line(s, card, book))
            bought = card["purchase"]
            if "trade" in card:
                records.append(record(bought, dict(book)[bought.expiry][bought.strike, bought.opt], broken[s.side], s.plays,
                                      expiry_day=card["decision"].expiry_day, session=s.context["session"], quiet=s.quiet, mood=s.context["mood"], vix=s.context["vix"], iv=_iv(s, bought),
                                      chosen=card["decision"].selected_plan))
    return {"lines": lines, "records": records, "days": days}


def trades(past: dict, symbol: str, first: dt.date) -> dict:
    """The list of the page, newest first, from `run`."""
    since = first.isoformat()
    out, days = [x for x in past["lines"] if x["at"] >= since], [d for d in past["days"] if d["day"] >= since]
    taken = [t for t in out if t["result"] != "REJECTED"]
    rs = [t["r"] for t in taken]
    curve = top = fall = 0.0
    for r in rs:
        curve += r
        top = max(top, curve)
        fall = max(fall, top - curve)
    mean = sum(rs) / len(rs) if rs else None
    half = 1.96 * (sum((r - mean) ** 2 for r in rs) / (len(rs) - 1) / len(rs)) ** 0.5 if len(rs) > 1 else None
    return {"symbol": symbol, "from": since, "limits": [with_limits(taken, a) for a in (100_000, 200_000, 300_000)], "days_with_setups": len(days), "days_with_prices": sum(d["prices"] for d in days), "trades": out[::-1],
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
    _, setups, broken = one
    book = option_charts(store, symbol, day)
    s, card = setups[place], decide(symbol, setups, book, broken, store.option_evidence(symbol))[place]
    candles = [c for c in store.candles(symbol, dt.datetime.combine(day, dt.time()) - dt.timedelta(days=65)) if c.ts.date() <= day]
    today, before = [c for c in candles if c.ts.date() == day], [c for c in candles if c.ts < at]
    closes = store.official_closes(symbol)
    then, whole = read_map(symbol, before, day, closes), read_map(symbol, candles, day, closes)
    rows = lambda cs: [[c.ts.isoformat(), round(c.open, 2), round(c.high, 2), round(c.low, 2), round(c.close, 2)] for c in cs]
    way = 1 if s.side == "CE" else -1
    trade, option, bought = card.get("trade"), None, card["purchase"]
    if trade:
        option = rows(sorted(dict(book)[bought.expiry][bought.strike, bought.opt].values(), key=lambda c: c.ts))
    plan = trade["play"] if trade else 3
    level = {c.ts: c.close for c in today}
    steps = [{**x, "index": level.get(dt.datetime.fromisoformat(x["at"]) - MINUTE, round(s.entry, 2))} for x in (trade or {}).get("steps", [])]
    return {
        "symbol": symbol, "day": day.isoformat(), "card": _line(s, card, book), "index": rows(today), "option": option,
        "missing": None if option else "No option prices are stored for that day." if not book else "No option was bought, so there is no option chart.",
        "plan": {"entry": round(s.entry, 2), "stop": round(s.stop, 2), "targets": {str(n): round(s.entry + way * n * s.risk, 2) for n, *_ in PLAYS[plan] if n >= 2},
                 "note": "Targets on NIFTY are the same multiples of the stop. The trade itself follows the option's price."},
        "steps": steps, "events": [{**e, "known": (dt.datetime.fromisoformat(e["at"]) + dt.timedelta(minutes=5)).isoformat()} for e in whole["events"]],
        "levels": [x for x in then["levels"] if x["name"].startswith("Previous")], "zones": then["zones"][:4], "structure": then["structure"], "targets": then["targets"],
        "breaks": sorted((t + MINUTE).isoformat() for t in broken[s.side] if t >= at), "pat": _pat(candles, day, at),
        "decision": {"charts": {str(k): v for k, v in s.context["charts"].items()}, "confidence": s.context["confidence"], "score": s.score, "coverage": s.coverage,
                     "items": s.items(), "writers": card.get("writers"), "pcr": card.get("pcr"),
                     "selector": card["decision"].shown(), "tried": card.get("tried", [])}}
