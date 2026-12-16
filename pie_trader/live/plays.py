"""The three plays, and what each one did after a setup.

R is the distance from entry to the first stop. Each step is
(price reached in R, share of the position booked there, stop moves to, in R).
The Java gateway applies the same rules to the option's price (PlayBook.java).
"""
from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass, field

from ..auto.candles import Candle

LOTS = 6  # the minimum position, and the one the gateway trades (trading.lots)


def _half_then_lot_by_lot(half_at: int, target: int, lots: int = LOTS) -> tuple:
    """Half at half_at, then one lot at a time at equal steps (an arithmetic
    progression) whose last one is the target."""
    half = lots // 2
    rest = lots - half
    gap = (target - half_at) / rest
    singles = tuple((half_at + gap * i, 1 / lots, 1) for i in range(1, rest))
    return (1, 0, 0), (half_at, half / lots, 1), *singles, (target, 1, None)


PLAYS = {
    3: ((1, 0, 0), (2, 1 / 3, 1), (3, 1, None)),
    6: _half_then_lot_by_lot(3, 6),    # 1:3, then 1:4, 1:5, 1:6
    10: _half_then_lot_by_lot(5, 10),  # 1:5, then 1:6.67, 1:8.33, 1:10
}
DAY_END = dt.time(15, 10)
MIN_HISTORY = 30  # fewer finished setups than this is not evidence


@dataclass
class _Leg:
    steps: tuple
    trails: bool = False
    stop: float = -1.0
    left: float = 1.0
    booked: float = 0.0
    next: int = 0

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
        return self._end(close, False) if last or (broken and self.trails and self.next >= 2) else None

    def _end(self, r: float, hit: bool) -> dict:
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


def band(score: int) -> str:
    return "70+" if score >= 70 else "50-69" if score >= 50 else "under 50"


def probabilities(outcomes: list[tuple[int, dict]], score: int) -> dict:
    """How often each play reached its full target. Measured, never estimated:
    with too little history the answer is None, and the card says so."""
    same = [o for s, o in outcomes if band(s) == band(score)]
    used, basis = (same, f"past setups scoring {band(score)}") if len(same) >= MIN_HISTORY else ([o for _, o in outcomes], "past setups")
    n = len(used)
    out = {"history": n, "basis": basis, "plays": {}}
    for play in PLAYS:
        if n < MIN_HISTORY:
            out["plays"][play] = None
            continue
        p = sum(o[str(play)]["hit"] for o in used) / n
        z = 1.96  # Wilson 95% range
        mid = (p + z * z / (2 * n)) / (1 + z * z / n)
        half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
        out["plays"][play] = {"probability": round(p, 3), "low": round(max(0.0, mid - half), 3), "high": round(mid + half, 3),
                              "average_r": round(sum(o[str(play)]["r"] for o in used) / n, 2)}
    return out


def choose_play(available: list[int], prob: dict) -> int:
    """The play that earned most per trade so far; 1:3 until there is history."""
    measured = {n: prob["plays"][n]["average_r"] for n in available if prob["plays"][n]}
    return max(measured, key=measured.get) if measured else 3
