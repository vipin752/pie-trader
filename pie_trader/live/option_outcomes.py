"""What one option purchase did under each exit plan, on the candles of exactly that option.

This is the only source of evidence about plans. NIFTY prices never enter: there is no
way in without a contract and its own candles. Nothing is worked out for a minute
without a price; such minutes are counted, and a result that has any is not evidence.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import asdict, dataclass

from ..auto.options import UNDERLYINGS
from .execution_cost import charges
from .options import OptionCandle
from .plays import DAY_END, LOTS, PLAYS, _Leg

MINUTE = dt.timedelta(minutes=1)
MARKS = (1, 2, 3, 5, 6, 8, 10)
BREAK_EVEN = 0.05      # a net result this close to nothing, in R, is neither a win nor a loss


class InvalidPurchase(ValueError):
    pass


@dataclass(frozen=True)
class Purchase:
    """One option and the price paid for it. It cannot exist with a contract that makes no sense."""
    setup_id: str
    underlying: str
    opt: str                 # CE | PE
    strike: float
    expiry: dt.date
    lot: int
    at: dt.datetime
    entry: float
    stop: float

    def __post_init__(self):
        known = UNDERLYINGS.get(self.underlying)
        wrong = ("unknown index" if known is None else "the type must be CE or PE" if self.opt not in ("CE", "PE") else
                 "the lot size is not the index's" if self.lot != known.lot else "the strike makes no sense" if not self.strike > 0 else
                 "the option had already ended" if self.expiry < self.at.date() else
                 "the stop must be above zero and below the entry" if not 0 < self.stop < self.entry else "")
        if wrong:
            raise InvalidPurchase(f"{self.underlying} {self.strike:g} {self.opt}: {wrong}.")

    @property
    def risk(self) -> float:
        """Of one unit."""
        return self.entry - self.stop

    @property
    def name(self) -> str:
        return f"{self.strike:g} {self.opt}"

    def identity(self) -> dict:
        return {k: v.isoformat() if isinstance(v, dt.date) else v for k, v in asdict(self).items()} | {"risk": round(self.risk, 4)}


def follow(p: Purchase, chart: dict[dt.datetime, OptionCandle], play: int, broken: set) -> dict:
    """The trade minute by minute. `chart`: the option's own candles. `broken`: minutes whose close broke the 3-minute trail."""
    if p.at not in chart:
        return {"error": f"{p.name} has no price at {p.at:%H:%M}."}
    leg, risk, lots, units = _Leg(PLAYS[play], play > 3), p.risk, LOTS[play], LOTS[play] * p.lot
    at = lambda r: round(p.entry + r * risk, 2)
    steps, t, last, missing, sales, took = [{"at": p.at.isoformat(), "what": f"Buy {lots} lots", "price": p.entry}], p.at, p.entry, 0, 0, 0.0
    while True:
        c, over = chart.get(t), t.time() >= DAY_END
        missing += c is None
        last = c.close if c else last
        before, r = leg.next, lambda price: (price - p.entry) / risk
        if c and t > p.at and r(c.open) < leg.stop:       # a gap below the stop sells at the opening price, not at the stop
            done = leg._end(r(c.open), False)
        elif c or over:
            low, high, close = (c.low, c.high, c.close) if c else (last, last, last)
            done = leg.update(r(low), r(high), r(close), over, t in broken)
        else:
            done = None
        for price_r, share, to in PLAYS[play][before:leg.next]:
            sold = round(share * lots)
            sales += sold > 0
            took += sold * p.lot * at(price_r)
            steps.append({"at": t.isoformat(), "price": at(price_r),
                          "what": f"1:{price_r} reached. " + (f"Sell {sold} lot{'s' if sold > 1 else ''}, stop" if sold else "Stop") + " at " + ("the buying price" if to == 0 else f"1:{to}")})
        if done:
            left = round(leg.left * lots)
            how = "TARGET" if done["hit"] else "DAY END" if over and leg.exit > leg.stop else \
                "STRUCTURE" if leg.trails and t in broken and leg.exit > leg.stop else "STOP" if leg.stop < 0 else "BUYING PRICE"
            why = {"TARGET": f"Target 1:{play} reached", "DAY END": "End of the day", "STRUCTURE": "The 3-minute trend broke"}.get(how, "Stop")
            price = at(leg.exit)
            steps.append({"at": t.isoformat(), "what": f"{why}. Sell the last {left} lot{'s' if left > 1 else ''}" if left < lots else f"{why}. Sell all {lots} lots", "price": price})
            bought, took = p.entry * units, took + left * p.lot * price
            gross, cost = took - bought, charges(bought, took, sales + 2)
            return {"play": play, "lots": lots, "units": units, "entry": p.entry, "stop": round(p.stop, 2), "cost": round(bought), "risk": round(risk * units),
                    "gross": round(gross), "charges": cost, "spread": None, "result": round(gross - cost), "orders": sales + 2,
                    "gross_r": round(gross / (risk * units), 3), "r": round((gross - cost) / (risk * units), 3), "hit": done["hit"], "how": how,
                    "minutes": int((t - p.at).total_seconds() // 60), "missing": missing, "ended": (t + MINUTE).isoformat(), "steps": steps}
        t += MINUTE


def excursion(p: Purchase, chart: dict) -> dict:
    """How far the option went for and against the purchase before its first stop or the day's end, in R, and when it first reached each mark."""
    best, worst, minutes, t = 0.0, 0.0, {}, p.at
    while t.time() < DAY_END:
        c = chart.get(t)
        if c:
            worst = min(worst, (c.low - p.entry) / p.risk)
            if c.low <= p.stop:
                break
            best = max(best, (c.high - p.entry) / p.risk)
            for n in MARKS:
                if best >= n:
                    minutes.setdefault(str(n), int((t - p.at).total_seconds() // 60))
        t += MINUTE
    return {"mfe": round(best, 2), "mae": round(worst, 2), "minutes_to": minutes}


def word(r: float) -> str:
    return "WIN" if r > BREAK_EVEN else "LOSS" if r < -BREAK_EVEN else "BREAK EVEN"


def record(p: Purchase, chart: dict, broken: set, room: list[int], **about) -> dict:
    """The three plans on one purchase: one piece of evidence. `room`: plans whose target had room at that time.
    `known`: when the last of the three ended. Before that minute nobody may use it."""
    plans = {str(n): follow(p, chart, n, broken) for n in PLAYS}
    short = ("gross_r", "r", "result", "gross", "charges", "how", "hit", "minutes", "ended", "orders")
    return {**p.identity(), "room": list(room), **about, "missing": max(x.get("missing", 0) for x in plans.values()), "error": next((x["error"] for x in plans.values() if "error" in x), None),
            "plans": {n: {k: x[k] for k in short} for n, x in plans.items() if "error" not in x}, "known": max((x["ended"] for x in plans.values() if "error" not in x), default=None), **excursion(p, chart)}


def usable(records: list[dict], before: dt.datetime | None = None) -> tuple[list[dict], dict]:
    """The records that may serve as evidence at `before`, each purchase once, and how many were left out and why."""
    out, seen, left = [], set(), {"later": 0, "missing prices": 0, "no valid option": 0, "twice": 0}
    for r in records:
        try:
            Purchase(r["setup_id"], r["underlying"], r["opt"], r["strike"], dt.date.fromisoformat(r["expiry"]), r["lot"], dt.datetime.fromisoformat(r["at"]), r["entry"], r["stop"])
        except (KeyError, TypeError, ValueError):
            left["no valid option"] += 1
            continue
        if r.get("error") or r.get("missing") or len(r.get("plans", {})) < len(PLAYS):
            left["missing prices"] += 1
        elif before is not None and dt.datetime.fromisoformat(r["known"]) > before:
            left["later"] += 1
        elif r["setup_id"] in seen:
            left["twice"] += 1
        else:
            seen.add(r["setup_id"])
            out.append(r)
    return out, left
