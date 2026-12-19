"""Where a setup could go: up to three targets from real levels and zones, with what each would bring after charges.

RESEARCH ONLY. The plans 1:3, 1:6 and 1:10, their sales and their stops are chosen elsewhere (selector.py, PlayBook.java) and are
not touched. Everything here is worked out from the candles that were finished when the setup was found, so the same card gives
the same answer today and in a year.
"""
from __future__ import annotations

import datetime as dt
import math

from ..auto.candles import Candle, resample
from ..auto.options import UNDERLYINGS, OptionContract, bs_price
from .execution_cost import charges
from .liquidity import read_map
from .options import MAX_IN_THE_MONEY, MAX_RISK_PCT, MIN_RISK_PCT, greeks, implied_volatility
from .plays import DAY_END, LOTS
from .zones import Chart, day_candles, frame_bars, long_liquidity

VERSION = 1
NAMES = ("Conservative", "Standard", "Extended")
APART = 1.3                # the next target is at least this much farther than the one before
SAME = 0.0006              # levels this close, as a share of the price, are one target
DAYS = 60                  # past days that tell how far price goes from this minute
ENOUGH_DAYS = 30
RARE = 0.10                # reached on fewer past days than this: there is not enough market left
MINIMUM_R = 3              # the smallest approved plan
MINUTE = dt.timedelta(minutes=1)


def moved(minutes: list[Candle], at: dt.datetime, up: bool, distance: float) -> dict:
    """On the last days, from this minute until everything is sold: how often price went so far this way, and how long it took.
    It counts every day, not only days with a setup, so it measures the market and not the setup."""
    days: dict[dt.date, list[Candle]] = {}
    for c in minutes:
        if c.ts.date() < at.date() and at.time() <= c.ts.time() < DAY_END:
            days.setdefault(c.ts.date(), []).append(c)
    part = distance / minutes[-1].close
    took = []
    last = sorted(days)[-DAYS:]
    for d in last:
        start = days[d][0].open
        hit = next((k for k, c in enumerate(days[d], 1) if (c.high - start if up else start - c.low) >= part * start), None)
        if hit:
            took.append(hit)
    took.sort()
    return {"days": len(last), "reached": len(took), "share": round(len(took) / len(last), 2) if last else None, "minutes": took[len(took) // 2] if took else None}


def targets(symbol: str, minutes: list[Candle], up: bool, entry: float, closes: dict) -> list[dict]:
    """Every level and opposing zone ahead that was known then, nearest first. What lies together is one target with several names."""
    day = minutes[-1].ts.date()
    seen = read_map(symbol, minutes, day, closes)
    side, found = "BSL" if up else "SSL", []
    for x in (seen["levels"] if seen else []):
        if x["side"] == side and x["state"] == "OPEN":
            found.append((x["price"], x["name"]))
    for p in (seen["pools"] if seen else []):
        if p["side"] == side:
            found.append((p["price"], f"{'equal ' if p['equal'] else 'swing '}{'highs' if up else 'lows'}, 15 min" if p["equal"] else f"swing {'high' if up else 'low'}, 15 min"))
    for x in long_liquidity(day_candles(minutes), day):
        if x["side"] == side and x["state"] == "OPEN" and x["whole"] and x["frame"] in ("quarter", "half", "year"):
            found.append((x["price"], x["name"]))
    for frame in ("15", "30"):
        bars, step = frame_bars(minutes, frame)
        for z in Chart(bars, step).near(entry, 60):
            if z.acts_up != up and (z.bottom > entry if up else z.top < entry):
                found.append((round(z.bottom if up else z.top, 2), f"{z.name.lower()} against it, {frame} min"))
    ahead = sorted({(p, n) for p, n in found if (p - entry) * (1 if up else -1) > 0}, key=lambda x: abs(x[0] - entry))
    out: list[dict] = []
    for p, n in ahead:
        if out and abs(p - out[-1]["price"]) <= SAME * entry:
            if n not in out[-1]["names"]:
                out[-1]["names"].append(n)
        else:
            out.append({"price": p, "names": [n]})
    return out


def pullback(today: list[Candle], up: bool, entry: float, stop: float, volume: dict | None) -> dict:
    """How price came back before the turn, with the figures behind the word. `today`: five-minute candles up to the setup's."""
    if len(today) < 4:
        return {"kind": "No valid pullback confirmation", "why": ["Too few five-minute candles today."]}
    last, before = today[-1], today[-21:-1]
    sign = 1 if up else -1
    far = max(range(len(today) - 1), key=lambda i: today[i].high if up else -today[i].low)
    start = min((c.low for c in today[:far + 1]), default=0) if up else max((c.high for c in today[:far + 1]), default=0)
    top, after = today[far].high if up else today[far].low, today[far + 1:]
    back = min(c.low for c in after) if up else max(c.high for c in after)
    leg = (top - start) * sign
    depth = (top - back) * sign / leg if leg > 0 else None
    usual = sum(c.high - c.low for c in before) / len(before)
    body, span = abs(last.close - last.open), last.high - last.low
    strength, place = body / usual if usual else 0, ((last.close - last.low) if up else (last.high - last.close)) / span if span else 0.5
    through = (last.close - top) * sign > 0
    relative = (volume or {}).get("relative")
    strong = strength >= 1.2 and place >= 0.65
    kind = "No valid pullback confirmation" if depth is None or depth <= 0.05 else "Reversal risk" if depth > 1 else "Deep pullback" if depth > 0.62 else \
        "Strong continuation pullback" if strong and depth <= 0.5 else "Weak or failed pullback" if strength < 0.4 or place < 0.4 else "Normal pullback"
    why = [f"Price gave back {depth:.0%} of the move from {start:,.2f} to {top:,.2f}." if depth is not None and depth > 0.05 else "Price did not come back before this entry."]
    why.append(f"The turning candle's body is {strength:.1f} times the usual range, and it closed {place:.0%} of the way to its {'high' if up else 'low'}.")
    why.append("It closed beyond the end of the first move." if through else "It has not passed the end of the first move yet.")
    why.append(f"The near-month future traded {relative:.1f} times its usual volume." if relative is not None else "The volume of the near-month future is not known.")
    return {"kind": kind, "why": why, "depth_pct": None if depth is None else round(100 * depth), "candle": round(strength, 2), "close_pct": round(100 * place), "volume": relative}


def vwap(minutes: list[Candle], day: dt.date) -> dict | None:
    """Of the day so far: index prices weighted with the near-month future's volume. None when a part of the volume is not known."""
    today = [c for c in minutes if c.ts.date() == day]
    if not today or sum(c.volume > 0 for c in today) < 0.9 * len(today):
        return None
    total = sum(c.volume for c in today)
    return {"price": round(sum((c.high + c.low + c.close) / 3 * c.volume for c in today) / total, 2), "source": "index prices, volume of the near-month future"}


def plan(symbol: str, card: dict, minutes: list[Candle], closes: dict | None = None) -> dict:
    """`card`: a stored setup. `minutes`: every stored minute before it was found, oldest first, and none later."""
    at, d, bought = dt.datetime.fromisoformat(card["found_at"]).replace(tzinfo=None), card["detail"], card.get("card") or {}
    minutes = [c for c in minutes if c.ts + MINUTE <= at]
    if not minutes or minutes[-1].ts.date() != at.date():
        return {"error": "The prices before this card are not stored, so its targets cannot be worked out."}
    up, entry, stop = card["side"] == "CE", d["entry"], d["stop"]
    risk = abs(entry - stop)
    left = max(0, int((dt.datetime.combine(at.date(), DAY_END) - at).total_seconds() // 60))
    option, unit, lot = None, None, UNDERLYINGS[symbol].lot if symbol in UNDERLYINGS else None
    if bought.get("option") and bought.get("entry") and bought.get("expiry") and lot:
        strike, opt = bought["option"].split()
        option = OptionContract(symbol, dt.date.fromisoformat(bought["expiry"]), float(strike), opt)
        unit = {"entry": bought["entry"], "stop": bought["stop"], "iv": implied_volatility(entry, option, at, bought["entry"])}
        lots = LOTS.get(bought.get("play") or 3, 3)

    ahead, chosen = targets(symbol, minutes, up, entry, closes or {}), []
    close_by = [t for t in ahead if abs(t["price"] - entry) < risk]      # nearer than the stop: in the way, and no target
    for t in ahead:
        if len(chosen) < 3 and abs(t["price"] - entry) >= risk and (not chosen or abs(t["price"] - entry) >= APART * abs(chosen[-1]["price"] - entry)):
            chosen.append(t)
    rows, remaining = [], lots if option else None
    for i, name in enumerate(NAMES):
        if i >= len(chosen):
            rows.append({"tier": name, "available": False, "reason": "No farther level or zone is stored ahead." if chosen else "No level or zone is stored ahead."})
            continue
        t, distance = chosen[i], abs(chosen[i]["price"] - entry)
        past = moved(minutes, at, up, distance)
        row = {"tier": name, "price": t["price"], "names": t["names"], "points": round(distance, 2), "r": round(distance / risk, 2), "past": past, "available": True, "reason": ""}
        if past["days"] >= ENOUGH_DAYS and past["share"] < RARE:
            row |= {"available": False, "reason": f"Only {past['reached']} of the last {past['days']} days moved so far between this minute and 3:10."}
        if option and unit["iv"]:
            after = min(left, past["minutes"] or left)
            then = bs_price(t["price"], option, at + dt.timedelta(minutes=after), unit["iv"])
            units = lots * lot
            cost, gross, lost = unit["entry"] * units, (then - unit["entry"]) * units, (unit["entry"] - unit["stop"]) * units
            fees, fees_lost = charges(cost, cost + gross, 2), charges(cost, cost - lost, 2)
            row |= {"premium": then, "gross": round(gross), "net": round(gross - fees), "net_r": round((gross - fees) / (lost + fees_lost), 2)}
        rows.append(row)
    usable = [r for r in rows if r["available"]]
    for k, r in enumerate(usable):                       # an idea for later, not what is sold
        if remaining is not None:
            part = remaining if k == len(usable) - 1 else max(1, lots // len(usable)) if remaining > 1 else 0
            remaining -= part
            r |= {"book": part, "left": remaining}
    # Only a level that some day really reached in the time that is left: last month's low is no target of one afternoon.
    far = max((t["price"] for t in ahead if moved(minutes, at, up, abs(t["price"] - entry))["reached"]), key=lambda p: abs(p - entry), default=None)
    beyond = None if far is None or abs(far - entry) <= 10 * risk else {"price": far, "names": next(t["names"] for t in ahead if t["price"] == far), "r": round(abs(far - entry) / risk, 1)}
    first = rows[0].get("r")
    five = [c for c in resample([c for c in minutes if c.ts.date() == at.date()], 5) if c.ts + 5 * MINUTE <= at]
    return {"version": VERSION, "minutes_left": left, "entry": entry, "stop": stop, "risk": round(risk, 2), "rows": rows, "in_the_way": close_by[:4], "beyond": beyond,
            "option": option and {"name": bought["option"], "lots": lots, "lot": lot, "iv": unit["iv"] and round(100 * unit["iv"], 1), "known": unit["iv"] is not None},
            "approved_plan": bought.get("play"), "pullback": pullback(five, up, entry, stop, d.get("volume")), "vwap": vwap(minutes, at.date()),
            "warning": f"The first target is only {first} times the stop away. The smallest approved plan needs {MINIMUM_R}." if first is not None and first < MINIMUM_R else None}


def strikes(symbol: str, card: dict, day: dict, target: float | None) -> dict:
    """In, at and out of the money side by side at the card's minute, from the stored prices of each option. `day`: Store.option_day."""
    at, d, bought = dt.datetime.fromisoformat(card["found_at"]).replace(tzinfo=None), card["detail"], card.get("card") or {}
    up, spot, stop = card["side"] == "CE", d["entry"], d["stop"]
    expiries = sorted({c.expiry for c in day if c.opt == card["side"] and c.expiry >= at.date()})
    if bought.get("expiry"):
        expiry = dt.date.fromisoformat(bought["expiry"])
    else:
        expiry = next((e for e in expiries if e > at.date()), None)
    listed = sorted((c for c in day if c.opt == card["side"] and c.expiry == expiry), key=lambda c: c.strike)
    if not listed:
        return {"rows": [], "note": "No option prices are stored for this minute."}
    money = min(listed, key=lambda c: abs(c.strike - spot)).strike
    inside = [c for c in listed if (c.strike < money if up else c.strike > money) and abs(c.strike - spot) <= spot * MAX_IN_THE_MONEY]
    outside = [c for c in listed if (c.strike > money if up else c.strike < money)]
    shown = sorted(inside, key=lambda c: abs(c.strike - spot))[:5] + [c for c in listed if c.strike == money] + sorted(outside, key=lambda c: abs(c.strike - spot))[:2]
    rows = []
    for c in sorted(shown, key=lambda c: -c.strike if up else c.strike):
        past = [x for t, x in sorted(day[c].items()) if t + MINUTE <= at]
        where = "At the money" if c.strike == money else "In the money" if (c.strike < money) == up else "Out of the money"
        row = {"option": f"{c.strike:g} {c.opt}", "where": where, "chosen": bought.get("option") == f"{c.strike:g} {c.opt}"}
        if not past or (at - past[-1].ts) > dt.timedelta(minutes=5):
            rows.append(row | {"verdict": "No price stored for this minute."})
            continue
        price = round(past[-1].close, 2)
        then = next((x for x in reversed(past) if x.ts <= at - dt.timedelta(minutes=30)), past[0])
        iv = implied_volatility(spot, c, at, price)
        row |= {"price": price, "oi": past[-1].oi or None, "oi_change_pct": round(100 * (past[-1].oi / then.oi - 1), 1) if past[-1].oi and then.oi else None}
        if iv is None:
            rows.append(row | {"verdict": "Its price does not fit the index price."})
            continue
        low = bs_price(stop, c, at, iv)
        pct = (price - low) / price * 100
        row |= {**greeks(spot, c, at, iv), "stop": low, "risk_pct": round(pct, 1)}
        if target:
            row["at_target"] = bs_price(target, c, at + dt.timedelta(minutes=60), iv)
            row["reward"] = round((row["at_target"] - price) / (price - low), 2) if price > low else None
        row["verdict"] = f"The stop would risk {pct:.1f}% of its price; at most {MAX_RISK_PCT:.0f}% is allowed." if pct > MAX_RISK_PCT else \
            f"The stop is only {pct:.1f}% away; ordinary movement would hit it." if pct < MIN_RISK_PCT else \
            "Out of the money: the rules never buy it." if where == "Out of the money" else "The stop fits."
        rows.append(row)
    return {"rows": rows, "expiry": expiry.isoformat(), "lot": UNDERLYINGS[symbol].lot if symbol in UNDERLYINGS else None,
            "note": "Last traded prices of that minute. Buying and selling prices are checked live before an order, and are not stored."}


def expected_days(days: list[Candle], distance: float, up: bool) -> dict:
    """From every stored day: how many sessions until price had gone this far. For targets that a day cannot reach."""
    took, starts = [], days[:-1]
    for i, c in enumerate(starts):
        part = distance / days[-1].close * c.close
        hit = next((k for k, x in enumerate(days[i + 1:], 1) if (x.high - c.close if up else c.close - x.low) >= part), None)
        if hit:
            took.append(hit)
    took.sort()
    q = lambda p: took[min(len(took) - 1, math.floor(p * len(took)))] if took else None
    return {"starts": len(starts), "reached": len(took), "half_within": q(0.5), "most_within": q(0.8)}
