"""Volume spread analysis (VSA): does the volume agree with the candle?

An index has no volume of its own, so its candles carry the volume of the
near-month future. Where that is missing the answer is None, never a guess.
The limits below come from the owner's "Candle Strength" chart script.
"""
from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass

from ..auto.candles import Candle

AVERAGE = 30            # candles in the average, this one included
DAYS, MIN_DAYS = 10, 5  # same-time-of-day average
BODY, WICK = 0.26, 0.74


@dataclass
class Reading:
    relative: float    # volume against its average
    spread: float      # high to low against its average
    strength: int      # 0 weak, 1 moderate, 2 strong, 3 strongest
    close_at: float    # 0 = closed at the low, 1 = at the high
    rejects: str       # "CE" long lower wick, "PE" long upper wick, "" neither

    def supports(self, side: str) -> bool:
        """The candle moved this way on real volume and closed near its end."""
        closed_well = (self.close_at if side == "CE" else 1 - self.close_at) >= 0.6
        absorbed = self.relative > 2 and self.spread < 0.75  # much volume, little movement
        return self.strength >= 1 and closed_well and not absorbed


class VolumeSpread:
    """One timeframe. Feed every closed candle in order."""

    def __init__(self):
        self.recent: deque = deque(maxlen=AVERAGE)
        self.by_time: dict = defaultdict(lambda: deque(maxlen=DAYS))

    def update(self, b: Candle) -> Reading | None:
        if b.volume <= 0:
            return None
        spread = b.high - b.low
        self.recent.append((b.volume, spread))
        slot = self.by_time[b.ts.time()]
        usual = sum(slot) / len(slot) if len(slot) >= MIN_DAYS else 0
        slot.append(b.volume)
        if len(self.recent) < AVERAGE or spread <= 0:
            return None
        relative = b.volume / (sum(v for v, _ in self.recent) / AVERAGE)
        if usual:
            # The open and the close are always busy; that alone is not strength.
            relative = min(relative, b.volume / usual)
        wide = spread / (sum(s for _, s in self.recent) / AVERAGE)
        strength = 3 if relative > 3 else 2 if relative > 2 and wide > 1.5 else 1 if relative > 1 and wide > 0.75 else 0
        rejects = ""
        if abs(b.close - b.open) < BODY * spread:
            if min(b.open, b.close) - b.low >= WICK * spread:
                rejects = "CE"
            elif b.high - max(b.open, b.close) >= WICK * spread:
                rejects = "PE"
        return Reading(relative, wide, strength, (b.close - b.low) / spread, rejects)
