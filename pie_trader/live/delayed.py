"""The market day that people without a broker account may see: real prices, at least 30 days old.

SEBI allows price data for education only after 30 days (circular of 8 May 2026).
The age is decided here and nowhere else, so no page can ask for a newer day.
"""
from __future__ import annotations

import datetime as dt

from .chain import read_chain
from .news import overview
from .pastday import review

LAG = dt.timedelta(days=30)
BAR = 5  # minutes in one point of the chart


def delayed_day(store, symbol: str, today: dt.date) -> dict:
    newest = today - LAG
    end = dt.datetime.combine(newest + dt.timedelta(days=1), dt.time())
    candles = [c for c in store.candles(symbol, end - dt.timedelta(days=12)) if c.ts < end]
    if not candles:
        return {"day": None, "error": "No prices that are at least 30 days old are stored yet."}
    day = candles[-1].ts.date()
    checked = review(store, symbol, day)
    if "error" in checked:
        return {"day": day.isoformat(), "error": checked["error"]}
    return {"day": day.isoformat(), "checked": checked,
            "prices": [[c.ts.isoformat(), c.close] for c in candles if c.ts.date() == day and (c.ts.minute + 1) % BAR == 0],
            "chain": _chain(store, symbol, day, checked["lot"], candles[-1]),
            "news": overview(store, day)}


def _chain(store, symbol: str, day: dt.date, lot: int, last) -> dict | None:
    """The closing option chain of that day; None when PIE Trader had not stored one."""
    charts = {c: m for c, m in store.option_day(symbol, day).items() if m and any(k.oi for k in m.values())}
    expiry = min((c.expiry for c in charts if c.expiry >= day), default=None)
    if expiry is None:
        return None
    strikes: dict = {}
    for c, minutes in charts.items():
        if c.expiry == expiry:
            k = minutes[max(minutes)]
            strikes.setdefault(c.strike, {})["call" if c.opt == "CE" else "put"] = {
                "price": k.close, "close": 0, "bid": 0, "ask": 0, "volume": 0, "oi": k.oi}
    rows = [{"strike": s, "call": v.get("call"), "put": v.get("put")} for s, v in sorted(strikes.items())]
    at = last.ts + dt.timedelta(minutes=1)
    return {"symbol": symbol, "lot": lot, "spot": last.close, "spotClose": 0, "expiry": expiry.isoformat(), "expiries": [],
            "asOf": at.isoformat(), "rows": rows,
            "reading": read_chain(symbol, lot, last.close, expiry, at, rows, store.open_interest_before(symbol, expiry, day))}
