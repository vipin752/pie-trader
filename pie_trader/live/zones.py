"""Zones and liquidity of one index with their whole life: who made them, how often price came back, and how they ended.

It explains. The finder keeps its own order blocks (auto/smc.py) and reads nothing from here, so nothing here opens,
changes or refuses a trade. Only finished candles are used: a zone is known from the candle that completed it.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

from ..auto.candles import Candle, resample
from ..auto.smc import SMC
from ..auto.structure import Structure

VERSION = 1                      # of these rules; stored with every zone
FRAMES = {"3": 3, "5": 5, "15": 15, "30": 30, "60": 60, "day": None}
PARENT = {"3": "15", "5": "15", "15": "60", "30": "day", "60": "day", "day": None}
SHOWN = {"3": 125, "5": 150, "15": 125, "30": 130, "60": 140, "day": 130}     # candles on the chart
NEAR = 0.04                      # zones this close to the price, as a share of it
WICK = 0.4                       # a rejection candle's wick is at least this much of its range


@dataclass
class Zone:
    kind: str                    # ORDER_BLOCK | GAP | REJECTION
    up: bool                     # made by buyers
    top: float
    bottom: float
    created: dt.datetime         # the candle it is drawn from
    known: dt.datetime           # the end of the candle that completed it
    made_by: str
    touches: int = 0
    first_touch: dt.datetime | None = None
    last_touch: dt.datetime | None = None
    depth: float = 0.0           # deepest way into it, 0 to 1, while it stood
    reaction: float = 0.0        # farthest way out of it after a touch, in its own heights, while it stood
    turned: dt.datetime | None = None
    reclaimed: dt.datetime | None = None
    ended: dt.datetime | None = None
    filled: bool = False         # a gap: a body closed in it or a wick crossed it
    _out: bool = False           # price has been outside since the last touch

    @property
    def acts_up(self) -> bool:
        """The side it speaks for now."""
        return self.up if self.turned is None or self.reclaimed else not self.up

    @property
    def name(self) -> str:
        if self.kind == "REJECTION":
            return "Rejection block"
        if self.kind == "GAP":
            return "Inverse fair value gap" if self.turned else "Fair value gap"
        return "Reclaimed block" if self.reclaimed else "Breaker block" if self.turned else "Mitigation block" if self.touches else "Order block"

    @property
    def state(self) -> str:
        return "ENDED" if self.ended else "RECLAIMED" if self.reclaimed else "TURNED" if self.turned else "FILLED" if self.filled else "TOUCHED" if self.touches else "FRESH"

    def update(self, c: Candle, end: dt.datetime) -> None:
        """One finished candle after the zone was known."""
        if self.ended:
            return
        acts, height = self.acts_up, max(self.top - self.bottom, 1e-9)
        inside = c.low <= self.top and c.high >= self.bottom
        if inside:
            if self._out or not self.touches:
                self.touches += 1
                self.first_touch, self.last_touch = self.first_touch or end, end
            self.depth = max(self.depth, min(1.0, (self.top - c.low if acts else c.high - self.bottom) / height))
            self._out = False
        else:
            self._out = True
        if self.touches:
            self.reaction = max(self.reaction, (c.high - self.top if acts else self.bottom - c.low) / height)
        if self.kind == "GAP" and not self.turned and (c.close < self.top or c.low <= self.bottom if self.up else c.close > self.bottom or c.high >= self.top):
            self.filled = True
        if (c.close < self.bottom) if acts else (c.close > self.top):      # a body closed through the far side
            if self.kind == "REJECTION" or self.reclaimed or self.kind == "GAP" and self.turned:
                self.ended = end
            elif self.turned:
                self.reclaimed = end
            else:
                self.turned = end
            if not self.ended:
                self.touches, self.first_touch, self.last_touch, self.depth, self.reaction, self._out = 0, None, None, 0.0, 0.0, True

    def shown(self, frame: str) -> dict:
        iso = lambda t: t and t.isoformat()
        return {"frame": frame, "kind": self.name, "side": "CE" if self.acts_up else "PE", "top": round(self.top, 2), "bottom": round(self.bottom, 2), "state": self.state,
                "created": iso(self.created), "known": iso(self.known), "madeBy": self.made_by, "touches": self.touches, "firstTouch": iso(self.first_touch), "lastTouch": iso(self.last_touch),
                "depthPct": round(100 * self.depth), "reaction": round(self.reaction, 1), "turned": iso(self.turned), "reclaimed": iso(self.reclaimed), "ended": iso(self.ended)}


def frame_bars(minutes: list[Candle], frame: str) -> tuple[list[Candle], dt.timedelta]:
    """Finished candles of one chart of minutes."""
    tf = FRAMES[frame]
    step = dt.timedelta(minutes=tf)
    end = minutes[-1].ts + dt.timedelta(minutes=1)
    return [c for c in resample(minutes, tf) if min(c.ts + step, dt.datetime.combine(c.ts.date(), dt.time(15, 30))) <= end], step


class Chart:
    """One timeframe, candle by candle: structure, and every zone with its life."""

    def __init__(self, bars: list[Candle], step: dt.timedelta):
        self.bars, self.step = bars, step
        self.structure = Structure(2, 2)
        self.zones: list[Zone] = []
        self.rows: list[dict] = []               # breaks and sweeps
        broke = None                             # the last break of structure
        smc, seen = SMC(self.structure, max_zones=10 ** 9, gap_required=True), {"OB": 0, "FVG": 0}
        for i, c in enumerate(bars):
            end = c.ts + step
            for z in self.zones:
                z.update(c, end)
            self.zones = [z for z in self.zones if not z.ended or end - z.ended < dt.timedelta(days=30)]
            trend, events = self.structure.trend, self.structure.update(c)
            smc.update(c, events)
            usual = sum(x.high - x.low for x in bars[max(0, i - 20):i]) / max(1, min(i, 20))
            large = usual > 0 and abs(c.close - c.open) > 1.5 * usual
            for e in events:
                name = {"BOS": "Break of structure", "CHOCH": "Market structure shift" if large else "Change of character", "SWEEP": "Liquidity sweep"}[e.kind]
                self.rows.append({"at": c.ts.isoformat(), "kind": name, "side": "CE" if e.direction == "up" else "PE", "level": round(e.level, 2), "displacement": large})
                if e.kind == "SWEEP":
                    up, body = e.direction == "up", (min(c.open, c.close), max(c.open, c.close))
                    low, high = (c.low, body[0]) if up else (body[1], c.high)
                    if c.high > c.low and (high - low) / (c.high - c.low) >= WICK:
                        self.zones.append(Zone("REJECTION", up, high, low, c.ts, end, f"Sweep of {e.level:,.2f}"))
                else:
                    broke = self.rows[-1]
            for name, found in (("OB", smc.obs), ("FVG", smc.fvgs)):
                for z in found[seen[name]:]:
                    if name == "OB" and any(o.kind == "ORDER_BLOCK" and o.created == bars[z.created_idx].ts and o.up == (z.direction == "up") for o in self.zones):
                        continue     # the same candle, found again by the next break
                    at = bars[z.created_idx if name == "OB" else z.created_idx - 1].ts
                    by = f"{broke['kind']} at {broke['level']:,.2f}" if name == "OB" and broke else "Three candles with a gap between them"
                    self.zones.append(Zone("ORDER_BLOCK" if name == "OB" else "GAP", z.direction == "up", z.top, z.bottom, at, end, by))
                seen[name] = len(found)
            if len(smc.fvgs) > 400:                              # SMC looks at all of its own each candle; ours carry on here
                del smc.fvgs[:300], smc.obs[:max(0, len(smc.obs) - 50)]
                seen = {"OB": len(smc.obs), "FVG": len(smc.fvgs)}

    def swings(self) -> list[dict]:
        out = []
        for swings, names in ((self.structure.highs, ("HH", "LH")), (self.structure.lows, ("HL", "LL"))):
            for old, new in zip(swings, swings[1:]):
                out.append({"at": self.bars[new.idx].ts.isoformat(), "price": round(new.price, 2), "name": names[0] if new.price > old.price else names[1], "top": names[0] == "HH", "taken": new.taken})
        return sorted(out, key=lambda s: s["at"])

    def near(self, price: float, most: int = 14) -> list[Zone]:
        """Zones that still count, nearest first."""
        away = lambda z: 0.0 if z.bottom <= price <= z.top else min(abs(z.top - price), abs(z.bottom - price))
        alive = [z for z in self.zones if not z.ended and not (z.kind == "GAP" and z.filled and not z.turned) and away(z) <= price * NEAR]
        return sorted(alive, key=away)[:most]

    def inducement(self, price: float) -> list[dict]:
        """The small swing that lies between the price and the nearest block: stops rest there, and price often takes them first."""
        out = []
        for up in (True, False):
            block = next((z for z in self.near(price, 50) if z.kind == "ORDER_BLOCK" and z.acts_up == up and (z.top < price if up else z.bottom > price)), None)
            swings = self.structure.lows if up else self.structure.highs
            rest = block and next((s for s in reversed(swings) if not s.taken and (block.top < s.price < price if up else price < s.price < block.bottom)), None)
            if rest:
                out.append({"side": "CE" if up else "PE", "price": round(rest.price, 2), "at": self.bars[rest.idx].ts.isoformat(), "block": [round(block.bottom, 2), round(block.top, 2)]})
        return out


# ── liquidity of the longer past ──
def _quarter(d: dt.date) -> tuple: return d.year, (d.month - 1) // 3
def _half(d: dt.date) -> tuple: return d.year, (d.month - 1) // 6


PERIODS = (("day", "Previous day", lambda d: d), ("week", "Previous week", lambda d: d.isocalendar()[:2]), ("month", "Previous month", lambda d: (d.year, d.month)),
           ("quarter", "Previous quarter", _quarter), ("half", "Previous half-year", _half), ("year", "Previous year", lambda d: d.year))


def _starts(key, day: dt.date) -> dt.date:
    while key(day - dt.timedelta(days=1)) == key(day):
        day -= dt.timedelta(days=1)
    return day


def long_liquidity(days: list[Candle], today: dt.date) -> list[dict]:
    """High and low of the finished day, week, month, quarter, half-year and year before today, and what price did there since.
    `days`: one candle for each day, today's included as far as it goes. A sweep is never a trade: `confirmed` tells when the
    daily chart broke its structure the other way afterwards."""
    out = []
    structure, breaks = Structure(2, 2), []
    for c in days:
        breaks += [(c.ts.date(), e.direction) for e in structure.update(c) if e.kind != "SWEEP"]
    for name, words, key in PERIODS:
        now = key(today)
        before = [c for c in days if key(c.ts.date()) != now and c.ts.date() < today]
        if not before:
            continue
        last = key(before[-1].ts.date())
        period = [c for c in before if key(c.ts.date()) == last]
        since = [c for c in days if c.ts.date() > period[-1].ts.date()]
        begins = _starts(key, period[0].ts.date())
        whole = name == "day" or days[0].ts.date() <= begins + dt.timedelta(days=4)      # holidays and weekends at its start
        box = {"frame": name, "from": period[0].ts.date().isoformat(), "to": period[-1].ts.date().isoformat(), "whole": whole}
        high, low = max(c.high for c in period), min(c.low for c in period)
        for price, top in ((high, True), (low, False)):
            row = {"name": f"{words} {'high' if top else 'low'}", "price": round(price, 2), "side": "BSL" if top else "SSL", "state": "OPEN", "at": None, "confirmed": None, **box}
            for c in since:
                if (c.close > price) if top else (c.close < price):
                    row["state"], row["at"] = "BROKEN", row["at"] or c.ts.date().isoformat()
                elif (c.high > price) if top else (c.low < price):
                    row["state"], row["at"] = "SWEPT", c.ts.date().isoformat()
                elif row["state"] == "BROKEN":
                    row["state"] = "SWEPT"            # it closed back inside: the way through did not last
            if row["state"] == "SWEPT":
                row["confirmed"] = next((d.isoformat() for d, way in breaks if d.isoformat() >= row["at"] and way == ("down" if top else "up")), None)
            out.append(row)
    return out


def story(side: str | None, bias: dict, price: float, above: list, below: list, sequence: str, inducement: list[dict], rows: list[dict]) -> dict:
    """The facts of the other cards in sentences, and what to watch for on each side. No chance is named, because none is measured."""
    word = {"CE": "up", "PE": "down", None: "without a clear way"}
    larger = [bias.get(k) for k in ("day", "week", "month")]
    count = {s: larger.count(s) for s in ("CE", "PE")}
    lean = "CE" if count["CE"] > count["PE"] else "PE" if count["PE"] > count["CE"] else None
    say = [f"The finished day points {word[bias.get('day')]}, the week {word[bias.get('week')]}, the month {word[bias.get('month')]}."]
    say.append("The five charts do not agree now." if side is None else f"The five charts point {word[side]} now." if lean is None else
               f"The five charts point {word[side]} now, the same way as the larger candles." if lean == side else f"The five charts point {word[side]} now, against the larger candles: a move against them is often shorter.")
    say.append(f"The 15-minute chart shows {sequence}.")
    last = rows[-1] if rows else None
    if last:
        say.append(f"Its last event was a {last['kind'].lower()} at {last['level']:,.2f}.")
    plans = []
    for up, ahead, behind in ((True, above, below), (False, below, above)):
        if not ahead:
            continue
        first = ahead[0]
        trap = next((i for i in inducement if (i["side"] == "CE") == up), None)
        plans.append({"side": "CE" if up else "PE", "if": f"A 15-minute candle closes {'above' if up else 'below'} {first['price']:,.2f} ({first['name']}).",
                      "then": f"The next liquidity is {ahead[1]['price']:,.2f} ({ahead[1]['name']})." if len(ahead) > 1 else "No stored level lies beyond it.",
                      "not": f"A wick through it that closes back is a sweep, and speaks for the other side{f', towards ' + format(behind[0]['price'], ',.2f') if behind else ''}.",
                      "trap": trap and f"Stops rest at {trap['price']:,.2f}, before the block {trap['block'][0]:,.2f} to {trap['block'][1]:,.2f}. Price may take them first."})
    return {"lean": lean, "sentences": say, "scenarios": plans}


def day_candles(minutes: list[Candle]) -> list[Candle]:
    out = []
    for c in minutes:
        if out and out[-1].ts.date() == c.ts.date():
            b = out[-1]
            b.high, b.low, b.close = max(b.high, c.high), min(b.low, c.low), c.close
        else:
            out.append(Candle(dt.datetime.combine(c.ts.date(), dt.time(9, 15)), c.open, c.high, c.low, c.close))
    return out


def chart_bars(minutes: list[Candle], frame: str, days: list[Candle]) -> tuple[list[Candle], dt.timedelta]:
    """Small charts need only the last weeks; the day chart takes every stored day."""
    if frame == "day":
        over = minutes[-1].ts.time() >= dt.time(15, 29)
        return [c for c in days if c.ts.date() < minutes[-1].ts.date() or over], dt.timedelta(hours=6, minutes=15)
    back = {"3": 15, "5": 25, "15": 60}.get(frame, 100)
    since = minutes[-1].ts - dt.timedelta(days=back)
    return frame_bars([c for c in minutes if c.ts >= since], frame)


def view(symbol: str, minutes: list[Candle], frame: str, days: list[Candle] | None = None) -> dict | None:
    """One chart with its zones, swings and events, its parent's zones, and the liquidity of the longer past. `minutes` end now."""
    if not minutes:
        return None
    price, end = minutes[-1].close, minutes[-1].ts + dt.timedelta(minutes=1)
    days = days or day_candles(minutes)
    bars, step = chart_bars(minutes, frame, days)
    if len(bars) < 10:
        return None
    chart = Chart(bars, step)
    parent = None
    if PARENT[frame]:
        parent = Chart(*chart_bars(minutes, PARENT[frame], days))
    shown = bars[-SHOWN[frame]:]
    first = shown[0].ts.isoformat()
    zones = [z.shown(frame) for z in chart.near(price)]
    above_one = [z.shown(PARENT[frame]) for z in parent.near(price, 6)] if parent else []
    for z in zones:                                                    # a small zone inside a large one of the same side
        z["inParent"] = next((p["kind"] for p in above_one if p["side"] == z["side"] and p["bottom"] <= z["top"] and p["top"] >= z["bottom"]), None)
    return {"symbol": symbol, "frame": frame, "parent": PARENT[frame], "at": end.isoformat(), "price": round(price, 2), "version": VERSION,
            "candles": [[c.ts.isoformat(), round(c.open, 2), round(c.high, 2), round(c.low, 2), round(c.close, 2)] for c in shown],
            "zones": zones, "parentZones": above_one, "swings": [s for s in chart.swings() if s["at"] >= first], "events": [e for e in chart.rows if e["at"] >= first],
            "inducement": chart.inducement(price), "trend": {"up": "CE", "down": "PE"}.get(chart.structure.trend),
            "parentTrend": parent and {"up": "CE", "down": "PE"}.get(parent.structure.trend),
            "long": long_liquidity(days, minutes[-1].ts.date())}
