"""The option chart: live prices of every strike, and which one to buy."""
from __future__ import annotations

import datetime as dt
from collections import deque
from dataclasses import dataclass, field

from ..auto.candles import Candle
from ..auto.options import OptionContract, bs_price

MAX_RISK_PCT = 10.0      # entry ₹100 → stop no lower than ₹90
MAX_SPREAD_PCT = 3.0
MAX_IN_THE_MONEY = 0.012  # of the index: 300 points at 25,000
MAX_AGE = dt.timedelta(seconds=10)


@dataclass
class _Quote:
    ltp: float
    bid: float
    ask: float
    at: dt.datetime
    minutes: deque = field(default_factory=lambda: deque(maxlen=200))  # (minute, last price)
    candle: Candle | None = None


@dataclass
class Pick:
    contract: OptionContract
    entry: float
    stop: float

    @property
    def risk_pct(self) -> float:
        return (self.entry - self.stop) / self.entry * 100


def strikes_to_try(setup, listed) -> list[float]:
    """In the money, at the last 15-minute higher high (calls) or lower low (puts), then deeper.
    Deeper strikes follow the index more closely, so the same stop is a smaller part of their price.
    When the market hardly moves: at the money first."""
    sign = 1 if setup.side == "CE" else -1
    depth = lambda k: sign * (setup.entry - k)
    if not listed:
        return []
    money = min(listed, key=lambda k: abs(k - setup.entry))
    inside = sorted((k for k in listed if k != money and 0 < depth(k) <= setup.entry * MAX_IN_THE_MONEY), key=depth)
    if setup.quiet:
        return [money, *inside]
    if setup.strike_level is None or not inside:
        return inside
    start = min(inside, key=lambda k: (abs(k - setup.strike_level), depth(k)))
    return inside[inside.index(start):]


class OptionBook:
    def __init__(self):
        self.quotes: dict[OptionContract, _Quote] = {}
        self.finished: list[tuple[OptionContract, Candle]] = []

    def on_tick(self, symbol: str, expiry: dt.date, strike: float, opt: str, ltp: float, bid: float, ask: float, at: dt.datetime):
        if ltp <= 0:
            return
        contract = OptionContract(symbol, expiry, strike, opt)
        q = self.quotes.setdefault(contract, _Quote(ltp, bid, ask, at))
        q.ltp, q.bid, q.ask, q.at = ltp, bid, ask, at
        minute = at.replace(second=0, microsecond=0)
        if q.minutes and q.minutes[-1][0] == minute:
            q.minutes[-1] = (minute, ltp)
        else:
            q.minutes.append((minute, ltp))
        if q.candle and q.candle.ts == minute:
            k = q.candle
            k.high, k.low, k.close = max(k.high, ltp), min(k.low, ltp), ltp
        else:
            if q.candle:
                self.finished.append((contract, q.candle))
            q.candle = Candle(minute, ltp, ltp, ltp, ltp)

    def take_finished(self, before: dt.datetime) -> list[tuple[OptionContract, Candle]]:
        """Every strike's candles that ended by `before`, once each."""
        for c, q in self.quotes.items():
            if q.candle and q.candle.ts < before:
                self.finished.append((c, q.candle))
                q.candle = None
        out, self.finished = self.finished, []
        return out

    def pick(self, setup, now: dt.datetime) -> tuple[Pick | None, str]:
        """The first of strikes_to_try that passes every check, or why none does."""
        live = [(c, q) for c, q in self.quotes.items()
                if c.underlying == setup.symbol and c.opt == setup.side and c.expiry > now.date() and now - q.at <= MAX_AGE]
        if not live:
            return None, "No live option price."
        expiry = min(c.expiry for c, _ in live)
        listed = {c.strike: (c, q) for c, q in live if c.expiry == expiry}
        reason = ""
        for k in strikes_to_try(setup, list(listed)):
            c, q = listed[k]
            pick, why = self._check(c, q, setup, now)
            if pick:
                return pick, ""
            reason = reason or f"{c.strike:g} {c.opt}: {why}"
        return None, reason or "No live price for a strike in the money."

    def _check(self, c: OptionContract, q: _Quote, setup, now) -> tuple[Pick | None, str]:
        if q.bid > 0 and q.ask > 0 and (q.ask - q.bid) / q.ltp * 100 > MAX_SPREAD_PCT:
            return None, "the gap between buy and sell price is too wide."
        before = [p for m, p in q.minutes if m <= setup.touched_at]
        if not before:
            return None, "its chart is too short to confirm."
        if q.ltp <= before[-1] and setup.risk > 0:
            return None, "the option has not risen since price turned."
        iv = implied_volatility(setup.entry, c, now, q.ltp)
        if iv is None:
            return None, "its price does not fit the index price."
        pick = Pick(c, q.ltp, bs_price(setup.stop, c, now, iv))
        if pick.risk_pct > MAX_RISK_PCT:
            return None, f"the stop risks {pick.risk_pct:.0f}% of its price; the most allowed is {MAX_RISK_PCT:.0f}%."
        if pick.stop >= pick.entry:
            return None, "no room for a stop."
        return pick, ""


def implied_volatility(spot: float, c: OptionContract, now: dt.datetime, price: float) -> float | None:
    lo, hi = 0.01, 2.0
    if not bs_price(spot, c, now, lo) <= price <= bs_price(spot, c, now, hi):
        return None
    for _ in range(40):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if bs_price(spot, c, now, mid) < price else (lo, mid)
    return (lo + hi) / 2
