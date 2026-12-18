"""Which way the market goes now, before any entry is looked for.

A scalper's question: what do the 1, 3, 5, 15 and 30-minute charts do? Each
points the way of its last break of structure. Four of the five must point one
way; that is the side, and it can change during the day.

The last finished day, week and month, and where the market opened, are shown
as confidence and never stop a trade: a month that closes up still has weeks
that go down (owner, 19 December 2026).

The last 15-minute higher high (lower low) of the earlier days must be behind
the price before an entry, and is where the strike comes from.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict, deque

from ..auto.candles import Candle
from ..auto.structure import Structure
from .context import Flow

FIRST_MINUTES = 5          # no trade before this much of the day is seen
CHARTS = (1, 3, 5, 15, 30)  # minutes
ENOUGH = 4                 # this many of them must point one way
QUIET = 0.7                # today's range against the usual range at this time


class DayPlan:
    def __init__(self, flow: Flow, charts: dict[int, Structure]):
        self.flow, self.charts = flow, charts
        self.day = None
        self.before = self.box = None                 # yesterday's and today's (high, low)
        self.higher_high = self.lower_low = None      # last of the earlier days, on the 15-minute chart
        self.open = 0.0
        self.usual: dict = defaultdict(lambda: deque(maxlen=10))
        self.quiet = False

    def update(self, c: Candle) -> None:
        """Before the charts see this candle."""
        if c.ts.date() != self.day:
            self.day, self.before, self.box, self.open = c.ts.date(), self.box, (c.high, c.low), c.open
            self.higher_high, self.lower_low = self._last(self.charts[15].highs, 1), self._last(self.charts[15].lows, -1)
            self.quiet = False
        self.box = max(self.box[0], c.high), min(self.box[1], c.low)
        if (c.ts.minute + 1) % 5 == 0:
            slot, spread = self.usual[c.ts.time()], self.box[0] - self.box[1]
            self.quiet = len(slot) >= 5 and spread < QUIET * sum(slot) / len(slot)
            slot.append(spread)

    @staticmethod
    def _last(swings, sign) -> float | None:
        for old, new in zip(reversed(swings[:-1]), reversed(swings)):
            if sign * (new.price - old.price) > 0:
                return new.price
        return None

    def opening(self) -> str | None:
        if not self.before:
            return None
        high, low = self.before
        if self.open > min(x for x in (high, self.higher_high) if x is not None):
            return "CE" if not (self.lower_low and self.open < self.lower_low) else None
        if self.open < max(x for x in (low, self.lower_low) if x is not None):
            return "PE"
        return None

    def ways(self) -> dict[int, str | None]:
        """Each chart's way."""
        return {tf: {"up": "CE", "down": "PE"}.get(self.charts[tf].trend) for tf in CHARTS}

    def side(self) -> str | None:
        """CE, PE, or None: the charts do not agree, so no trade now."""
        ways = list(self.ways().values())
        return next((s for s in ("CE", "PE") if ways.count(s) >= ENOUGH), None)

    def confidence(self, side: str) -> dict:
        """What speaks for this side. Counted, not a chance of winning."""
        return {"charts": list(self.ways().values()).count(side), "of": len(CHARTS),
                "larger": list(self.flow.bias.values()).count(side), "larger_against": sum(b not in (None, side) for b in self.flow.bias.values()),
                "opening": None if self.opening() is None else self.opening() == side}

    def view(self) -> dict:
        """The side now and the reasons for it, for the dashboard."""
        opening, side = self.opening(), self.side()
        ways = self.ways()
        price = lambda swing: swing and swing.price
        return {"day": self.day.isoformat() if self.day else None, "side": side, "bias": dict(self.flow.bias), "opening": opening,
                "charts": [{"minutes": tf, "way": ways[tf], "up_above": price(self.charts[tf].last_high()), "down_below": price(self.charts[tf].last_low())} for tf in CHARTS],
                "confidence": self.confidence(side) if side else None, "candles": self.flow.running(),
                "level": self.strike_level(side) if side else None, "higher_high": self.higher_high, "lower_low": self.lower_low,
                "yesterday": {"high": self.before[0], "low": self.before[1]} if self.before else None,
                "today": {"open": self.open, "high": self.box[0], "low": self.box[1]} if self.box else None, "quiet": self.quiet}

    def yesterday_taken(self, side: str) -> bool:
        """Yesterday's high (calls) or low (puts) is already behind us: wait for a pullback."""
        if not self.before:
            return False
        return self.box[0] > self.before[0] if side == "CE" else self.box[1] < self.before[1]

    def strike_level(self, side: str) -> float | None:
        return self.higher_high if side == "CE" else self.lower_low
