"""What the market is doing around a setup: the flow of the last finished day,
week and month, the part of the trading day, and how nervous the market is."""
from __future__ import annotations

import datetime as dt
from bisect import bisect_right

from ..auto.candles import Candle, PeriodAggregator, daily_key, monthly_key, weekly_key

# NSE's busy hours. Between them the market mostly waits.
SESSIONS = ((dt.time(9, 15), dt.time(10, 30)), (dt.time(11, 30), dt.time(13, 0)), (dt.time(13, 30), dt.time(15, 0)))
CALM_VIX = 16.0


def session(t: dt.time) -> int | None:
    return next((i for i, (start, end) in enumerate(SESSIONS, 1) if start <= t <= end), None)


def mood(vix: float | None) -> str | None:
    return None if vix is None else "normal" if vix < CALM_VIX else "aggressive"


def candle_bias(before: Candle, last: Candle) -> str | None:
    """Closing beyond the earlier candle continues; taking its high or low and
    closing back inside turns. Inside it, or both sides taken: no opinion."""
    if last.close > before.high:
        return "CE"
    if last.close < before.low:
        return "PE"
    took_high, took_low = last.high > before.high, last.low < before.low
    return None if took_high == took_low else "PE" if took_high else "CE"


class Flow:
    """Bias of the last finished day, week and month. `closes`: the exchange's closing price by day; where it is not known, the
    last candle of the day stands in."""

    def __init__(self, closes: dict[dt.date, float] | None = None):
        self.closes, self._day = closes if closes is not None else {}, None
        self._bars = {"day": PeriodAggregator(daily_key), "week": PeriodAggregator(weekly_key), "month": PeriodAggregator(monthly_key)}
        self._last: dict[str, Candle] = {}
        self.bias: dict[str, str | None] = dict.fromkeys(self._bars)
        self._keys = {"day": daily_key, "week": weekly_key, "month": monthly_key}
        self._open: dict[str, tuple] = {}         # the candle being made: key, open, (high, when), (low, when), close

    def update(self, c: Candle) -> None:
        for name, key in self._keys.items():
            k, old = key(c), self._open.get(name)
            if old is None or old[0] != k:
                self._open[name] = k, c.open, (c.high, c.ts), (c.low, c.ts), c.close
            else:
                _, start, high, low, _ = old
                self._open[name] = k, start, (c.high, c.ts) if c.high > high[0] else high, (c.low, c.ts) if c.low < low[0] else low, c.close
        for name, bars in self._bars.items():
            done = bars.update(c)
            if done:
                close = self.closes.get(self._day)          # of the last day in this day, week or month
                if close:
                    done.high, done.low, done.close = max(done.high, close), min(done.low, close), close
                if name in self._last:
                    self.bias[name] = candle_bias(self._last[name], done)
                self._last[name] = done
        self._day = c.ts.date()

    def running(self) -> dict:
        """The day, week and month candles as they stand, and which end came first: open-low-high-close or open-high-low-close."""
        return {name: {"open": start, "high": high[0], "low": low[0], "close": close,
                       "first": None if high[1] == low[1] else "low" if low[1] < high[1] else "high"}
                for name, (_, start, high, low, close) in self._open.items()}

    def supports(self, side: str) -> bool | None:
        """Only when all three agree. None: one of them has no clear direction yet."""
        seen = list(self.bias.values())
        return None if None in seen and len({b for b in seen if b}) < 2 else all(b == side for b in seen)


class Today:
    """The day's path. A rising day opens, makes its low first and then its high
    (open-low-high-close); a falling day the other way round. The second session
    usually pulls back, and the third goes on if that pullback held."""

    def __init__(self):
        self.day = None

    def update(self, c: Candle) -> None:
        if c.ts.date() != self.day:
            self.day, self.open, self.close = c.ts.date(), c.open, c.close
            self.high, self.low = (c.high, c.ts), (c.low, c.ts)
            self.first = None            # (direction, low, high) of the first session
        if c.high > self.high[0]:
            self.high = c.high, c.ts
        if c.low < self.low[0]:
            self.low = c.low, c.ts
        if self.first is None and c.ts.time() >= SESSIONS[0][1]:
            self.first = self._direction(), self.low[0], self.high[0]
        self.close = c.close

    def _direction(self) -> str | None:
        if self.close > self.open and self.low[1] < self.high[1]:
            return "CE"
        if self.close < self.open and self.high[1] < self.low[1]:
            return "PE"
        return None

    def supports(self, side: str, now: dt.datetime) -> bool | None:
        part = session(now.time())
        if part is None:
            return False
        if part == 1 or self.first is None:
            way = self._direction()
            return None if way is None else way == side
        way, low, high = self.first
        if way is None:
            return None
        return way == side and (self.low[0] >= low if side == "CE" else self.high[0] <= high)


class Vix:
    """India VIX by the minute."""

    def __init__(self, candles: list[Candle] = ()):
        self._at, self._value = [c.ts for c in candles], [c.close for c in candles]

    def add(self, at: dt.datetime, value: float) -> None:
        if not self._at or at > self._at[-1]:
            self._at.append(at)
            self._value.append(value)

    def at(self, now: dt.datetime) -> float | None:
        i = bisect_right(self._at, now) - 1
        return self._value[i] if i >= 0 and self._at[i].date() == now.date() else None
