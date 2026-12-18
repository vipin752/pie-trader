"""The three plays, and what each one did after a setup.

R is the distance from entry to the first stop. Each step is
(price reached in R, share of the position booked there, stop moves to, in R).
The Java gateway applies the same rules to the option's price (PlayBook.java).
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

from ..auto.candles import Candle

LOTS = {3: 3, 6: 6, 10: 10}  # the fewest lots of each play; which ones a client may trade is the Risk Engine's decision

PLAYS = {
    3: ((1, 0, 0), (2, 1 / 3, 0), (3, 1, None)),                  # 3 lots: 1 at 1:2, 2 at 1:3
    6: ((1, 0, 0), (3, 1 / 2, 0), (5, 1 / 3, 0), (6, 1, None)),   # 6 lots: 3 at 1:3, 2 at 1:5, 1 at 1:6
    10: ((1, 0, 0), (3, 0.3, 0), (5, 0.5, 0), (8, 0.1, 0), (10, 1, None)),  # 10 lots: 3 at 1:3, 5 at 1:5, 1 at 1:8, 1 at 1:10
}
DAY_END = dt.time(15, 10)


@dataclass
class _Leg:
    steps: tuple
    trails: bool = False
    stop: float = -1.0
    left: float = 1.0
    booked: float = 0.0
    next: int = 0
    exit: float = 0.0

    def update(self, worst: float, best: float, close: float, last: bool, broken: bool) -> dict | None:
        # Inside one candle the order is unknown, so the stop is taken to come first.
        if worst <= self.stop:
            return self._end(self.stop, False)
        while best >= self.steps[self.next][0]:
            at, share, stop = self.steps[self.next]
            if stop is None:
                return self._end(at, True)
            self.booked += share * at
            self.left -= share
            self.stop = stop
            self.next += 1
        # Once half is booked, the three-minute chart decides how long the single lots stay.
        return self._end(close, False) if last or (broken and self.trails and self.left <= 0.5 + 1e-9) else None

    def _end(self, r: float, hit: bool) -> dict:
        self.exit = r
        return {"r": round(self.booked + self.left * r, 2), "hit": hit}


@dataclass
class Outcome:
    """Follows one setup through later one-minute candles until every play has ended."""
    setup: object
    legs: dict = field(default_factory=lambda: {n: _Leg(steps, n > 3) for n, steps in PLAYS.items()})
    result: dict = field(default_factory=dict)

    def update(self, c: Candle, broken: set | frozenset = frozenset()) -> dict | None:
        """`broken`: sides whose three-minute trail (finder.Trail) this candle's close broke."""
        s = self.setup
        sign = 1 if s.side == "CE" else -1
        r = lambda price: sign * (price - s.entry) / s.risk
        new_day = c.ts.date() != s.found_at.date()  # no candle came at the day's end
        worst, best = sorted((r(c.low), r(c.high)))
        for n in list(self.legs):
            done = self.legs[n].update(worst, best, r(c.open if new_day else c.close), new_day or c.ts.time() >= DAY_END, s.side in broken)
            if done:
                self.result[str(n)] = done
                del self.legs[n]
        return self.result if not self.legs else None
