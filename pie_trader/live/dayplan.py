"""Which way today is for, before any entry is looked for.

1. The bias of the last finished day, week and month.
2. Where the market opened: above the last 15-minute higher high of the earlier
   days, or above yesterday's high, is for calls; below the lower low or
   yesterday's low is for puts.
Both must agree, or one of them must have no opinion. That 15-minute level is
also where the strike comes from.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict, deque

from ..auto.candles import Candle
from ..auto.structure import Structure
from .context import Flow

FIRST_MINUTES = 5          # no trade before this much of the day is seen
QUIET = 0.7                # today's range against the usual range at this time


class DayPlan:
    def __init__(self, flow: Flow, chart15: Structure):
        self.flow, self.chart15 = flow, chart15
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
            self.higher_high, self.lower_low = self._last(self.chart15.highs, 1), self._last(self.chart15.lows, -1)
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

    def side(self) -> str | None:
        """CE, PE, or None: no clear direction, so no trade."""
        votes = self.flow.supports("CE")
        bias = None if votes is None else "CE" if votes else "PE"
        opening = self.opening()
        if bias and opening and bias != opening:
            return None
        return bias or opening

    def view(self) -> dict:
        """Today's side and the reasons for it, for the dashboard."""
        opening, side = self.opening(), self.side()
        return {"day": self.day.isoformat() if self.day else None, "side": side, "bias": dict(self.flow.bias), "opening": opening,
                "agree": not (side is None and opening is not None and any(self.flow.bias.values())),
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
