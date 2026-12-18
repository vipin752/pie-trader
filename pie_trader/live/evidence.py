"""What finished option trades say about the three plans. Every figure is net of charges, in units of the first risk."""
from __future__ import annotations

import math

MIN_TRADES = 30        # fewer is not evidence


def advantage(records: list[dict], play: int) -> dict:
    """What this plan earned more than 1:3 on the same trades that had room for it."""
    d = [r["plans"][str(play)]["r"] - r["plans"]["3"]["r"] for r in records if play in r["room"]]
    out = {"trades": len(d), "average": None, "low": None, "high": None, "proven": False}
    if len(d) < MIN_TRADES:
        return out | {"says": f"Only {len(d)} finished option trades had room for 1:{play}; below {MIN_TRADES} nothing is proven."}
    mean = sum(d) / len(d)
    half = 1.96 * math.sqrt(sum((x - mean) ** 2 for x in d) / (len(d) - 1) / len(d))
    low, high = mean - half, mean + half
    return out | {"average": round(mean, 3), "low": round(low, 3), "high": round(high, 3), "proven": low > 0,
                  "says": f"On {len(d)} finished option trades it earned {mean:+.2f} R against 1:3, likely between {low:+.2f} and {high:+.2f}" + ("." if low > 0 else ": not proven better.")}


def chances(records: list[dict], expiry_day: bool) -> dict:
    """How often each plan reached its last target. Measured on option trades, never estimated."""
    known = [r for r in records if bool(r.get("expiry_day")) == expiry_day]
    out = {"history": len(known), "basis": "past option trades", "plays": {}}
    for play in (3, 6, 10):
        with_room = [r["plans"][str(play)] for r in known if play in r["room"]]
        n = len(with_room)
        if n < MIN_TRADES:
            out["plays"][play] = None
            continue
        p = sum(x["hit"] for x in with_room) / n
        low, high = wilson(p, n)
        out["plays"][play] = {"probability": round(p, 3), "low": low, "high": high, "average_r": round(sum(x["r"] for x in with_room) / n, 2), "trades": n}
    return out


def wilson(p: float, n: int) -> tuple[float, float]:
    """95% range of a share."""
    z = 1.96
    mid = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return round(max(0.0, mid - half), 3), round(min(1.0, mid + half), 3)
