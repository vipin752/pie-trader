"""What the last close says about the next opening. Measured, and never a reason for a trade."""
from __future__ import annotations

from ..auto.candles import Candle

# NIFTY 50, one-minute candles, 1,368 days from 3 June 2021 to 17 December 2026: after a close of this kind, in percent,
# how often the next day opened higher, rose from its opening price to its close, and closed higher.
MEASURED = {
    "UP_STRONG": (415, 67, 48, 55), "UP": (707, 66, 47, 55), "DOWN": (661, 56, 50, 49), "DOWN_WEAK": (322, 54, 52, 51), "ALL": (1368, 61, 49, 52),
}
PERIOD = "June 2021 to December 2026"


def outlook(symbol: str, minutes: list[Candle], official: dict | None = None) -> dict | None:
    """`minutes` end with the last known day, which may still be running. `official`: the exchange's closing prices by day."""
    official = official or {}
    days = sorted({c.ts.date() for c in minutes})
    if len(days) < 2:
        return None
    last = [c for c in minutes if c.ts.date() == days[-1]]
    before = next(c for c in reversed(minutes) if c.ts.date() == days[-2]).close
    before = official.get(days[-2], before)
    high, low, close = max(c.high for c in last), min(c.low for c in last), official.get(days[-1], last[-1].close)
    high, low = max(high, close), min(low, close)
    place = (close - low) / (high - low) if high > low else 0.5
    up = close >= before
    kind = ("UP_STRONG" if place >= 0.75 else "UP") if up else ("DOWN_WEAK" if place <= 0.25 else "DOWN")
    n, opens, rises, closes = MEASURED[kind]
    return {"symbol": symbol, "day": days[-1].isoformat(), "finished": last[-1].ts.strftime("%H:%M") >= "15:25",
            "close": round(close, 2), "official": days[-1] in official, "change_pct": round((close / before - 1) * 100, 2), "place_pct": round(place * 100), "kind": kind,
            # The measurement is of NIFTY 50. It says nothing about another index.
            "measured": {"days": n, "period": PERIOD, "opens_higher": opens, "rises_after_open": rises, "closes_higher": closes} if symbol == "NIFTY" else None}
