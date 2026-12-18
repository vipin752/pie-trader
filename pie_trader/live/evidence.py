"""What finished option trades say about the three plans. Every figure is net of charges, in units of the first risk."""
from __future__ import annotations

import datetime as dt
import math
import random
from collections import defaultdict
from statistics import median, quantiles

MIN_TRADES = 30        # fewer is not evidence; more is not proof by itself
RESAMPLES = 2000
NOT_ENOUGH = "NOT_ENOUGH_DATA"


def _normal(d: list[float]) -> tuple[float, float, float]:
    mean = sum(d) / len(d)
    half = 1.96 * math.sqrt(sum((x - mean) ** 2 for x in d) / (len(d) - 1) / len(d)) if len(d) > 1 else 0.0
    return mean, mean - half, mean + half


def by_week(days: list[dt.date], values: list[float]) -> tuple[float, float] | None:
    """95% range of the average when whole weeks are drawn again, because trades of one week share its market. The same
    values always give the same range. None with fewer than two weeks."""
    weeks: dict = defaultdict(list)
    for day, v in zip(days, values):
        weeks[day.isocalendar()[:2]].append(v)
    sums = [(sum(v), len(v)) for v in weeks.values()]
    if len(sums) < 2:
        return None
    draw, means = random.Random(7), []
    for _ in range(RESAMPLES):
        picked = draw.choices(sums, k=len(sums))
        means.append(sum(a for a, _ in picked) / sum(n for _, n in picked))
    means.sort()
    return means[int(0.025 * RESAMPLES)], means[int(0.975 * RESAMPLES) - 1]


def advantage(records: list[dict], play: int) -> dict:
    """What this plan earned more than 1:3 on the same trades that had room for it. Proven only when the usual 95% range and
    the one by weeks are both above zero."""
    same = [r for r in records if play in r["room"]]
    d = [r["plans"][str(play)]["r"] - r["plans"]["3"]["r"] for r in same]
    out = {"trades": len(d), "average": None, "low": None, "high": None, "weeks": None, "proven": False}
    if len(d) < MIN_TRADES:
        return out | {"says": f"Only {len(d)} finished option trades had room for 1:{play}; below {MIN_TRADES} nothing is proven."}
    mean, low, high = _normal(d)
    if low > 0:        # the slower question only when the first one is passed
        weeks = by_week([dt.date.fromisoformat(r["at"][:10]) for r in same], d)
        low, high = (min(low, weeks[0]), max(high, weeks[1])) if weeks else (min(low, 0.0), high)
        out["weeks"] = weeks and [round(x, 3) for x in weeks]
    return out | {"average": round(mean, 3), "low": round(low, 3), "high": round(high, 3), "proven": low > 0,
                  "says": f"On {len(d)} finished option trades it earned {mean:+.2f} R against 1:3, likely between {low:+.2f} and {high:+.2f}" + ("." if low > 0 else ": not proven better.")}


def time_to_target(records: list[dict], play: int, minutes_left: int) -> dict:
    """Among earlier trades with room for this plan: how many reached its last target within the minutes that are left, and what
    ended the others first. Trades that never got there count too. It informs; it does not choose or refuse a plan."""
    ends = [r["plans"][str(play)] for r in records if play in r["room"]]
    n = len(ends)
    if n < MIN_TRADES:
        return {"state": NOT_ENOUGH, "trades": n}
    share = lambda test: round(sum(map(test, ends)) / n, 3)
    took = sorted(e["minutes"] for e in ends if e["hit"])
    in_time = share(lambda e: e["hit"] and e["minutes"] <= minutes_left)
    quarter = quantiles(took, n=4, method="inclusive") if len(took) > 1 else [None, took[0] if took else None, None]
    return {"state": "READY", "trades": n, "minutes_left": minutes_left, "in_time": in_time, "in_time_range": list(wilson(in_time, n)), "reached": len(took),
            "minutes": quarter, "stop_first": share(lambda e: e["how"] == "STOP"), "buying_price_first": share(lambda e: e["how"] == "BUYING PRICE"),
            "structure_first": share(lambda e: e["how"] == "STRUCTURE"), "day_end_first": share(lambda e: e["how"] == "DAY END"), "never": share(lambda e: not e["hit"])}


def summary(records: list[dict], play: int) -> dict:
    """One plan over these trades. For the research report."""
    rows = [(r, r["plans"][str(play)]) for r in records]
    n = len(rows)
    if not n:
        return {"trades": 0}
    rs = [p["r"] for _, p in rows]
    mean, low, high = _normal(rs)
    weeks = by_week([dt.date.fromisoformat(r["at"][:10]) for r, _ in rows], rs)
    total = top = fall = 0.0
    for x in rs:
        total += x
        top = max(top, total)
        fall = max(fall, top - total)
    count = lambda how: sum(p["how"] == how for _, p in rows)
    hits = count("TARGET")
    return {"trades": n, "wins": sum(x > 0.05 for x in rs), "losses": sum(x < -0.05 for x in rs), "even": sum(abs(x) <= 0.05 for x in rs),
            "average": round(mean, 3), "range": [round(low, 3), round(high, 3)], "range_weeks": weeks and [round(x, 3) for x in weeks], "median": round(median(rs), 3),
            "gross_average": round(sum(p["gross_r"] for _, p in rows) / n, 3), "net": sum(p["result"] for _, p in rows), "charges": round(sum(p["charges"] for _, p in rows)), "fall": round(fall, 2),
            "target": round(hits / n, 3), "target_range": list(wilson(hits / n, n)), "stop": round(count("STOP") / n, 3), "buying_price": round(count("BUYING PRICE") / n, 3),
            "structure": round(count("STRUCTURE") / n, 3), "day_end": round(count("DAY END") / n, 3), "mfe": round(sum(r["mfe"] for r, _ in rows) / n, 2), "mae": round(sum(r["mae"] for r, _ in rows) / n, 2)}


def with_slippage(records: list[dict], play: int, percent: float) -> float | None:
    """Average net R if every purchase had cost and every sale brought this much less, in percent of the price. An assumption, not a measurement."""
    out = []
    for r in records:
        p, units = r["plans"][str(play)], {3: 3, 6: 6, 10: 10}[play] * r["lot"]
        bought, risk = r["entry"] * units, r["risk"] * units
        out.append(p["r"] - percent / 100 * (2 * bought + p["gross"]) / risk)
    return round(sum(out) / len(out), 3) if out else None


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
