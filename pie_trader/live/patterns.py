"""Candlestick patterns on closed candles: which side the last three favour."""
from __future__ import annotations

from ..auto.candles import Candle


def pattern(bars: list[Candle]) -> tuple[str, str] | None:
    """(side, name) of the pattern the last candle completes, or None."""
    if len(bars) < 3:
        return None
    a, b, c = bars[-3:]
    body = lambda k: abs(k.close - k.open)
    size = lambda k: k.high - k.low
    if size(c) <= 0:
        return None
    up, down = c.close > c.open, c.close < c.open
    middle = (a.open + a.close) / 2
    if size(a) > 0 and body(a) >= 0.5 * size(a) and body(b) <= 0.4 * body(a):
        if a.close < a.open and up and c.close > middle and b.low <= min(a.low, c.low):
            return "CE", "morning star"
        if a.close > a.open and down and c.close < middle and b.high >= max(a.high, c.high):
            return "PE", "evening star"
    if body(b) > 0 and body(c) > body(b):
        if up and b.close < b.open and c.close >= b.open and c.open <= b.close:
            return "CE", "bullish engulfing"
        if down and b.close > b.open and c.close <= b.open and c.open >= b.close:
            return "PE", "bearish engulfing"
    if body(c) <= 0.35 * size(c):
        if min(c.open, c.close) - c.low >= 0.6 * size(c) and c.low <= b.low:
            return "CE", "hammer"
        if c.high - max(c.open, c.close) >= 0.6 * size(c) and c.high >= b.high:
            return "PE", "shooting star"
    return None
