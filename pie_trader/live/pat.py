"""The owner's chart script "PAT [PieTrader]" in Python, for one timeframe.

Same rules and numbers as the script, on closed candles:

- Swing: the high (low) nine candles ago that no later candle beat. Highs and
  lows take turns.
- Structure: a close beyond the last swing is a BOS, or a CHoCH when it turns
  the way of the chart.
- Order block: the far end of that move, one ATR(14) deep. It ends when a
  candle closes beyond it. The script shows the newest two of each side.
- Liquidity: a high (low) with 30 lower (higher) candles on both sides. Trading
  through and closing back is a sweep.
- Trend line: through the last two 20-candle pivots, only rising lows or
  falling highs.

The script draws; it never buys. Nothing here opens a trade either.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass

from ..auto.candles import Candle

SWING, LIQUIDITY, TREND, ATR, SHOWN = 9, 30, 20, 14, 2


@dataclass
class Block:
    side: str          # CE: buyers below the price, PE: sellers above it
    edge: float        # the far end; a close beyond it ends the block
    near: float
    since: object      # time of the candle that made the edge
    made: object       # time of the break that proved it

    @property
    def bottom(self) -> float:
        return min(self.edge, self.near)

    @property
    def top(self) -> float:
        return max(self.edge, self.near)


@dataclass
class Mark:
    at: object
    kind: str          # BOS | CHOCH | SWEEP
    side: str          # the way it points
    level: float


class Pat:
    def __init__(self):
        self.bars: deque = deque(maxlen=600)
        self.n = 0
        self.turn = 1
        self.high = self.low = None             # last swing: (price, number of its candle)
        self.highs = self.lows = 0              # how many were seen
        self.drawn = {"CE": False, "PE": False}
        self.way: str | None = None
        self.atr: float | None = None
        self._first: list[float] = []
        self.blocks: dict[str, list[Block]] = {"CE": [], "PE": []}
        self.pools: dict[str, list[tuple[float, object]]] = {"CE": [], "PE": []}  # CE: lows (a sweep points up)
        self.pivots: dict[str, list[tuple[int, float]]] = {"CE": [], "PE": []}

    def update(self, c: Candle) -> list[Mark]:
        before = self.bars[-1].close if self.bars else None
        self.bars.append(c)
        self.n += 1
        self._range(c, before)
        self._swings()
        out = self._breaks(c)
        for side in ("CE", "PE"):
            up = side == "CE"
            live = self.blocks[side]
            self.blocks[side] = [b for i, b in enumerate(live) if i < len(live) - SHOWN or (c.close >= b.edge if up else c.close <= b.edge)]
        out += self._sweeps(c)
        self._pivot(TREND, lambda side, price, i: self.pivots[side].append((i, price)))
        for side in self.pivots:
            del self.pivots[side][:-2]
        return out

    def shown(self, side: str) -> list[Block]:
        return self.blocks[side][-SHOWN:]

    def trend_line(self, side: str) -> float | None:
        """Its price at the last candle: rising lows for CE, falling highs for PE."""
        if len(self.pivots[side]) < 2:
            return None
        (a, p), (b, q) = self.pivots[side]
        slope = (q - p) / (b - a)
        return q + slope * (self.n - 1 - b) if (slope > 0 if side == "CE" else slope < 0) else None

    def _range(self, c, before):
        reach = c.high - c.low if before is None else max(c.high - c.low, abs(c.high - before), abs(c.low - before))
        if self.atr is not None:
            self.atr += (reach - self.atr) / ATR
            return
        self._first.append(reach)
        if len(self._first) == ATR:
            self.atr = sum(self._first) / ATR

    def _swings(self):
        if len(self.bars) <= SWING:
            return
        old, later = self.bars[-1 - SWING], [self.bars[-i] for i in range(1, SWING + 1)]
        up, down = old.high >= max(b.high for b in later), old.low <= min(b.low for b in later)
        at = self.n - 1 - SWING
        if self.turn == 1 and down:
            self.turn, self.low, self.lows = -1, (old.low, at), self.lows + 1
            if self.highs > 1:
                self.drawn["PE"] = False
        elif self.turn == -1 and up:
            self.turn, self.high, self.highs = 1, (old.high, at), self.highs + 1
            if self.lows > 1:
                self.drawn["CE"] = False

    def _breaks(self, c) -> list[Mark]:
        out = []
        for side, swing, seen in (("PE", self.low, self.lows), ("CE", self.high, self.highs)):
            up = side == "CE"
            if seen < 2 or self.drawn[side] or not (c.close > swing[0] if up else c.close < swing[0]):
                continue
            self.drawn[side] = True
            out.append(Mark(c.ts, "CHOCH" if self.way != side else "BOS", side, swing[0]))
            self.way = side
            leg = list(self.bars)[-(self.n - swing[1]):]
            far = min(leg, key=lambda b: b.low) if up else max(leg, key=lambda b: b.high)
            if self.atr:
                edge = far.low if up else far.high
                self.blocks[side] = (self.blocks[side] + [Block(side, edge, edge + self.atr if up else edge - self.atr, far.ts, c.ts)])[-20:]
        return out

    def _sweeps(self, c) -> list[Mark]:
        out = []
        self._pivot(LIQUIDITY, lambda side, price, i: self.pools.__setitem__(side, (self.pools[side] + [(price, self.bars[-1 - LIQUIDITY].ts)])[-7:]))
        for side in ("CE", "PE"):
            up, keep = side == "CE", []
            for price, at in self.pools[side]:
                if not (c.low < price if up else c.high > price):
                    keep.append((price, at))
                elif c.close > price if up else c.close < price:
                    out.append(Mark(c.ts, "SWEEP", side, price))
            self.pools[side] = keep
        return out

    def _pivot(self, size, found):
        if len(self.bars) < 2 * size + 1:
            return
        middle, low, high = self.bars[-1 - size], True, True
        for i in range(1, 2 * size + 2):
            b = self.bars[-i]
            if b is middle:
                continue
            low, high = low and b.low > middle.low, high and b.high < middle.high
            if not (low or high):
                return
        if low:
            found("CE", middle.low, self.n - 1 - size)
        if high:
            found("PE", middle.high, self.n - 1 - size)
