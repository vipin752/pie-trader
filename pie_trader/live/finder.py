"""Finds trades on the index chart.

Only the side of the charts is traded (dayplan.py): four of the five charts must
agree, or there is no trade. There are two ways in. After a pullback: a 5-minute
candle turns price back to that side by a break of structure or a candlestick pattern, the 3 and 1-minute
charts agree, and the stop is beyond the pullback. Or from an order block:

1. A 15-minute order block: the last opposite candle before a 15-minute break
   of structure, with a fair value gap right after it. Without that gap the next
   candle that has one takes its place.
2. Price comes back into it for the first time.
3. A 3 or 5-minute candle then breaks structure away from it. That is the entry.
4. The stop is beyond the order block. The nearest liquidity must be at least
   three times that distance away, or there is no trade.

Only closed candles are used, so live and replay give the same setups.
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections import Counter, deque
from dataclasses import dataclass, field

from ..auto.candles import Candle
from ..auto.direction import MarketDirectionEngine
from ..auto.smc import SMC
from ..auto.structure import Structure
from .context import Flow, Today, Vix, mood, session
from .dayplan import DayPlan
from .patterns import pattern
from .plan_eligibility import has_room
from .plays import PLAYS
from .volume import Reading, VolumeSpread

MIN_R = 3.0
NAMESPACE = uuid.UUID("6f1d0f0e-7d0c-4a53-9a41-2f1f5d6c7b10")

# What each piece of evidence adds to the score out of 100. The order block and
# the confirmation are required, so every setup starts with both.
WEIGHTS = {
    "order_block_15m": 10, "confirmation": 5, "volume_spread": 20, "liquidity_sweep": 15, "bias": 15, "session_flow": 10,
    "daily_trend": 5, "weekly_trend": 5, "discount_or_premium": 5, "fair_value_gap": 5, "fii_dii": 5, "fii_positions": 5,
}

# Where each piece comes from, its chart, and whether "no" means that it speaks for the other side.
ABOUT = {
    "order_block_15m": ("index candles", "15 min", False), "confirmation": ("index candles", "3 or 5 min", False),
    "volume_spread": ("volume of the near-month future", "3 or 5 min", False), "liquidity_sweep": ("index candles", "1 and 15 min", False),
    "bias": ("index candles", "day, week, month", True), "session_flow": ("index candles", "1 min", True),
    "daily_trend": ("index candles", "day", True), "weekly_trend": ("index candles", "week", True),
    "discount_or_premium": ("index candles", "15 min", True), "fair_value_gap": ("index candles", "15 min", False),
    "fii_dii": ("NSE, after the close", "day", True), "fii_positions": ("NSE, after the close", "day", True),
}
ONLY_BLOCKS = {"order_block_15m", "fair_value_gap"}     # a pullback has no order block to look at


@dataclass
class FinderConfig:
    first_entry: dt.time = dt.time(9, 20)   # the first five minutes are only watched
    last_entry: dt.time = dt.time(14, 45)
    tap_minutes: int = 90            # confirmation must come this soon after price reaches the block
    sweep_minutes: int = 120         # a sweep this recent counts as evidence
    buffer_pct: float = 0.0002       # stop sits this far beyond the block
    min_stop_pct: float = 0.0005
    max_stop_pct: float = 0.006
    refined_stop: bool = False       # True: stop beyond the low (high) made inside the block, not beyond the whole block
    major_levels_only: bool = False  # True: ignore 15-minute swings when measuring room to the target
    clear_direction: bool = True     # only the side of the charts (DayPlan), and a 5-minute entry needs the 3 and 1-minute charts with it
    order_blocks: bool = True        # entries from a 15-minute order block
    pullbacks: bool = True           # entries after a pullback on the 5-minute chart, the side of the charts only


@dataclass
class Setup:
    symbol: str
    side: str                        # CE | PE
    found_at: dt.datetime            # when the confirming candle closed
    entry: float
    stop: float
    zone: tuple[float, float]
    touched_at: dt.datetime
    timeframe: int                   # 3 or 5, the confirming chart
    first_level: tuple[str, float]
    far_level: tuple[str, float]
    evidence: dict                   # name → True | False | None (not known)
    volume: dict | None = None       # the confirming candle's volume and size against their averages
    kind: str = "order_block"        # or "pullback"
    strike_level: float | None = None # the 15-minute higher high (lower low) the strike is taken from
    quiet: bool = False              # the market is moving less than usual
    known: dict | None = None        # when a piece of evidence was published, where it is not the moment of the setup
    context: dict | None = None      # day, week and month bias, session, India VIX; shown and stored, not scored by itself

    @property
    def id(self) -> str:
        return str(uuid.uuid5(NAMESPACE, f"{self.symbol}|{self.side}|{self.found_at}"))

    @property
    def risk(self) -> float:
        return abs(self.entry - self.stop)

    @property
    def score(self) -> int:
        """Out of everything. What is missing gives no points, and its weight goes to nobody; `coverage` tells how much was known."""
        return round(100 * sum(w for k, w in WEIGHTS.items() if self.evidence.get(k)) / sum(WEIGHTS.values()))

    @property
    def coverage(self) -> int:
        """How much of the evidence was known, out of 100."""
        return round(100 * sum(w for k, w in WEIGHTS.items() if self.evidence.get(k) is not None) / sum(WEIGHTS.values()))

    def items(self) -> list[dict]:
        """Every piece of evidence with its state, source, time and chart. The score uses `evidence` alone."""
        out = []
        for name in WEIGHTS:
            value, (source, frame, sided) = self.evidence.get(name), ABOUT[name]
            at = (self.known or {}).get(name, self.found_at if frame not in ("day", "week") else None)
            state = "NOT APPLICABLE" if name in ONLY_BLOCKS and self.kind != "order_block" else \
                "STALE" if value is None and at and name in ("fii_dii", "fii_positions") else "MISSING" if value is None else \
                "CONFLICTING" if value is False and sided else "AVAILABLE"
            out.append({"name": name, "state": state, "for": None if value is None else bool(value), "source": source, "timeframe": frame,
                        "at": at and at.isoformat()})
        return out

    @property
    def plays(self) -> list[int]:
        return [n for n in PLAYS if has_room(self.entry, self.far_level[1], self.risk, n)]

    def detail(self) -> dict:
        return {"entry": round(self.entry, 2), "stop": round(self.stop, 2), "order_block": [round(x, 2) for x in self.zone],
                "timeframe": self.timeframe, "first_level": list(self.first_level), "far_level": list(self.far_level),
                "kind": self.kind, "strike_level": self.strike_level, "quiet": self.quiet,
                "evidence": self.evidence, "items": self.items(), "coverage": self.coverage, "volume": self.volume, "context": self.context, "plays": self.plays}


class Bars:
    """Builds one timeframe from one-minute candles; returns a bar the moment it closes."""

    def __init__(self, minutes: int):
        self.minutes, self.bar, self.key = minutes, None, None

    def add(self, c: Candle) -> list[Candle]:
        slot = (c.ts.hour * 60 + c.ts.minute - 555) // self.minutes
        key, closed = (c.ts.date(), slot), []
        if self.bar and key != self.key:  # the bar's last minute had no candle
            closed.append(self.bar)
            self.bar = None
        if self.bar is None:
            self.key, self.bar = key, Candle(c.ts, c.open, c.high, c.low, c.close, c.volume)
        else:
            b = self.bar
            b.high, b.low, b.close = max(b.high, c.high), min(b.low, c.low), c.close
            b.volume = b.volume + c.volume if b.volume and c.volume else 0  # one unknown minute: not known
        if (c.ts.hour * 60 + c.ts.minute - 555 + 1) % self.minutes == 0:
            closed.append(self.bar)
            self.bar = None
        return closed


@dataclass
class Level:
    name: str
    price: float
    top: bool
    swept: bool = False


class Levels:
    """Highs and lows of yesterday, the last five days, last week and last month, with sweeps."""

    def __init__(self):
        self.days: deque = deque(maxlen=5)  # finished days: (high, low)
        self.day = self.week = self.month = None
        self.today = self.this_week = self.last_week = self.this_month = self.last_month = None
        self.levels: list[Level] = []

    def update(self, c: Candle) -> list[Level]:
        """Returns the levels this candle swept: traded through, closed back."""
        if c.ts.date() != self.day:
            if self.today:
                self.days.append(tuple(self.today))
            week = c.ts.date().isocalendar()[:2]
            if week != self.week:
                self.last_week, self.this_week, self.week = self.this_week, None, week
            month = (c.ts.year, c.ts.month)
            if month != self.month:
                self.last_month, self.this_month, self.month = self.this_month, None, month
            self.day, self.today = c.ts.date(), None
            self._rebuild()
        swept = []
        for lv in self.levels:
            if not lv.swept and (c.high > lv.price > c.close if lv.top else c.low < lv.price < c.close):
                lv.swept = True
                swept.append(lv)
        for box in ("today", "this_week", "this_month"):
            hi, lo = getattr(self, box) or (c.high, c.low)
            setattr(self, box, [max(hi, c.high), min(lo, c.low)])
        return swept

    def _rebuild(self):
        self.levels = []
        if self.days:
            self._pair("Yesterday", *self.days[-1])
        if len(self.days) == 5:
            self._pair("5-day", max(d[0] for d in self.days), min(d[1] for d in self.days))
        if self.last_week:
            self._pair("Last week", *self.last_week)
        if self.last_month:
            self._pair("Last month", *self.last_month)

    def _pair(self, name, high, low):
        self.levels += [Level(f"{name} high", high, True), Level(f"{name} low", low, False)]


class Trail:
    """Where an open trade should leave, on the three-minute chart: for calls, a
    candle that closes below the last higher low; for puts, above the last lower high."""

    def __init__(self, side: str):
        self.side, self.sign = side, 1 if side == "CE" else -1
        self.level: float | None = None
        self._seen = None

    def update(self, chart: Structure, bar: Candle) -> bool:
        """True when this candle's close broke it."""
        broken = self.level is not None and self.sign * (bar.close - self.level) < 0
        if broken:
            self.level = None
        swings = chart.lows if self.side == "CE" else chart.highs
        if len(swings) >= 2 and swings[-1].idx != self._seen:
            self._seen = swings[-1].idx
            new, before = swings[-1].price, swings[-2].price
            if self.sign * (new - before) > 0 and (self.level is None or self.sign * (new - self.level) > 0):
                self.level = new  # it only ever moves in the trade's favour
        return broken


@dataclass
class _Tap:
    since: dt.datetime
    extreme: float
    gap: bool                # an unfilled fair value gap lay at the block when price arrived
    rejected: bool = False   # a rejection candle on high volume since then


def _key(z) -> tuple:
    return z.created_idx, z.direction


class Finder:
    def __init__(self, symbol: str, cfg: FinderConfig | None = None, fii_dii: dict | None = None, vix: Vix | None = None,
                 fii_positions: dict | None = None, closes: dict | None = None):
        self.symbol, self.cfg = symbol, cfg or FinderConfig()
        self.fii_dii = fii_dii if fii_dii is not None else {}
        self.fii_positions = fii_positions if fii_positions is not None else {}
        self.bars = {tf: Bars(tf) for tf in (3, 5, 15, 30)}
        self.chart = {tf: Structure(2, 2) for tf in (1, 3, 5, 15, 30)}
        self.smc = SMC(self.chart[15], gap_required=True)
        self.flow, self.today, self.vix = Flow(closes), Today(), vix or Vix()
        self.plan = DayPlan(self.flow, self.chart)
        self.direction = MarketDirectionEngine(timeframes=("D", "W"))
        self.vsa = {tf: VolumeSpread() for tf in (3, 5)}
        self.trails = (Trail("CE"), Trail("PE"))
        self.broken: set[str] = set()             # sides whose trail this candle's close broke
        self.levels = Levels()
        self.sweeps: deque = deque(maxlen=50)   # (when, side it favours, name)
        self.taps: dict[tuple, _Tap] = {}
        self.done: set[tuple] = set()             # order blocks already used up
        self.used: set = set()                    # pullbacks already traded today
        self.why_not: Counter = Counter()

    def on_candle(self, c: Candle) -> list[Setup]:
        """Feed every one-minute candle in order."""
        end = c.ts + dt.timedelta(minutes=1)
        self.direction.update(c)
        self.flow.update(c)
        self.today.update(c)
        self.plan.update(c)
        self.chart[1].update(c)
        for lv in self.levels.update(c):
            self.sweeps.append((end, "PE" if lv.top else "CE", f"{lv.name} swept"))
        self._track_blocks(c)

        for bar in self.bars[30].add(c):
            self.chart[30].update(bar)
        for bar in self.bars[15].add(c):
            events = self.chart[15].update(bar)
            self.smc.update(bar, events)
            for e in events:
                if e.kind == "SWEEP":
                    self.sweeps.append((end, "CE" if e.direction == "up" else "PE", "15-minute swing swept"))
        found = []
        self.broken = set()
        for tf in (3, 5):
            for bar in self.bars[tf].add(c):
                events, volume = self.chart[tf].update(bar), self.vsa[tf].update(bar)
                if tf == 3:
                    self.broken |= {t.side for t in self.trails if t.update(self.chart[3], bar)}
                if volume and volume.rejects and volume.relative > 1:
                    self._note_rejection(volume.rejects, bar)
                for e in events:
                    if e.kind in ("BOS", "CHOCH"):
                        s = self._confirm("CE" if e.direction == "up" else "PE", tf, bar.close, end, volume)
                        if s:
                            found.append(s)
                if tf == 5 and self.cfg.pullbacks and not found:
                    s = self._pullback(bar, events, end, volume)
                    if s:
                        found.append(s)
        return found

    def _blocks(self, side: str):
        want = "up" if side == "CE" else "down"
        return [z for z in self.smc.obs if z.direction == want and not z.invalidated and _key(z) not in self.done]

    def _track_blocks(self, c: Candle):
        live = {_key(z) for z in self.smc.obs}
        self.done &= live
        self.taps = {k: t for k, t in self.taps.items() if k in live}
        for side in ("CE", "PE"):
            up = side == "CE"
            for z in self._blocks(side):
                tap = self.taps.get(_key(z))
                if tap is None:
                    if c.low <= z.top if up else c.high >= z.bottom:
                        gap = any(g.direction == z.direction and not g.filled and g.bottom <= z.top and g.top >= z.bottom
                                  for g in self.smc.fvgs)
                        self.taps[_key(z)] = _Tap(c.ts, c.low if up else c.high, gap)
                    continue
                tap.extreme = min(tap.extreme, c.low) if up else max(tap.extreme, c.high)
                if c.ts - tap.since > dt.timedelta(minutes=self.cfg.tap_minutes):
                    self.done.add(_key(z))  # it had its chance; a second visit is not a fresh block

    def _note_rejection(self, side: str, bar: Candle):
        for z in self._blocks(side):
            tap = self.taps.get(_key(z))
            if tap and bar.low <= z.top and bar.high >= z.bottom:
                tap.rejected = True

    def _confirm(self, side: str, tf: int, entry: float, now: dt.datetime, volume: Reading | None) -> Setup | None:
        cfg, up = self.cfg, side == "CE"
        if not cfg.order_blocks:
            return None
        if cfg.clear_direction and not self._clear(side, tf, entry, now):
            return None
        zones = [z for z in self._blocks(side) if _key(z) in self.taps and self.taps[_key(z)].since < now - dt.timedelta(minutes=tf)]
        if not zones:
            return None
        if not cfg.first_entry <= now.time() <= cfg.last_entry:
            return self._no("outside entry hours")
        z = zones[-1]
        tap = self.taps[_key(z)]
        buffer = entry * cfg.buffer_pct
        edge = tap.extreme if cfg.refined_stop else min(z.bottom, tap.extreme) if up else max(z.top, tap.extreme)
        stop = edge - buffer if up else edge + buffer
        risk = entry - stop if up else stop - entry
        if risk < entry * cfg.min_stop_pct:
            return self._no("stop too close")
        if risk > entry * cfg.max_stop_pct:
            return self._no("stop too far")

        ahead = self._ahead(side, entry)
        if not ahead:
            return self._no("no level ahead to aim at")
        if abs(ahead[0][1] - entry) < MIN_R * risk:
            return self._no("less than 1:3 to the next level")

        self.done.add(_key(z))
        return self._setup("order_block", side, now, entry, stop, (z.bottom, z.top), tap.since, tf, ahead, volume, {}, z, tap)

    def _setup(self, kind, side, now, entry, stop, zone, since, tf, ahead, volume, extra, z=None, tap=None) -> Setup:
        swept = next((n for t, s, n in reversed(self.sweeps) if s == side and now - t <= dt.timedelta(minutes=self.cfg.sweep_minutes)), None)
        daily, weekly = (self._trend(t) for t in ("D", "W"))
        vix = self.vix.at(now)
        discount = self.smc.in_discount(sum(zone) / 2)
        return Setup(self.symbol, side, now, entry, stop, zone, since, tf, ahead[0], ahead[-1], {
            "order_block_15m": z is not None,
            "confirmation": True,
            "volume_spread": volume and (volume.supports(side) or bool(tap and tap.rejected)),
            "liquidity_sweep": swept is not None,
            "bias": self.flow.supports(side),
            "session_flow": self.today.supports(side, now),
            "daily_trend": None if daily is None else daily == side,
            "weekly_trend": None if weekly is None else weekly == side,
            "discount_or_premium": None if discount is None else discount == (side == "CE"),
            "fair_value_gap": tap.gap if tap else None,
            "fii_dii": self._institutions(side, now.date()),
            "fii_positions": self._positions(side, now.date()),
        }, volume and {"relative": round(volume.relative, 2), "spread": round(volume.spread, 2), "strength": volume.strength},
            kind=kind, known={"fii_dii": max((d for d in self.fii_dii if d < now.date()), default=None), "fii_positions": max((d for d in self.fii_positions if d < now.date()), default=None)},
            strike_level=self.plan.strike_level(side), quiet=self.plan.quiet,
            context={"bias": dict(self.flow.bias), "confidence": self.plan.confidence(side), "charts": self.plan.ways(), "session": session(now.time()), "vix": vix, "mood": mood(vix), **extra})

    def _ahead(self, side: str, entry: float) -> list[tuple[str, float]]:
        """Liquidity not taken yet, nearest first."""
        up = side == "CE"
        ahead = [(lv.name, lv.price) for lv in self.levels.levels if lv.top == up and not lv.swept]
        if not self.cfg.major_levels_only:
            ahead += [("15-minute swing", s.price) for s in (self.chart[15].highs if up else self.chart[15].lows)[-12:] if not s.taken]
        return sorted((lv for lv in ahead if (lv[1] - entry) * (1 if up else -1) > 0), key=lambda lv: abs(lv[1] - entry))

    def _clear(self, side: str, tf: int, entry: float, now: dt.datetime) -> bool:
        if session(now.time()) is None:
            self._no("between the sessions")
            return False
        if self.plan.side() != side:
            self._no("fewer than four charts agree" if self.plan.side() is None else "against the charts")
            return False
        level = self.plan.strike_level(side)
        if level is None or (entry - level) * (1 if side == "CE" else -1) <= 0:
            self._no("the 15-minute level is not cleared yet")
            return False
        way = "up" if side == "CE" else "down"
        if tf == 5 and not self.chart[3].trend == self.chart[1].trend == way:
            self._no("the 3 and 1-minute charts do not confirm")
            return False
        return True

    def _pullback(self, bar: Candle, events, now: dt.datetime, volume: Reading | None) -> Setup | None:
        """With the side of the charts: price pulled back, then a 5-minute candle turned it, by a break of structure or a pattern."""
        side, chart, cfg = self.plan.side(), self.chart[5], self.cfg
        if side is None:
            return None
        up = side == "CE"
        today = [b for b in chart.candles[-75:] if b.ts.date() == now.date()]
        shape = pattern(today)
        turned = any(e.kind in ("BOS", "CHOCH") and e.direction == ("up" if up else "down") for e in events)
        if not turned and not (shape and shape[0] == side):
            return None
        if not cfg.first_entry <= now.time() <= cfg.last_entry:
            return self._no("outside entry hours")
        if not self._clear(side, 5, bar.close, now):
            return None
        # The pullback: from today's extreme so far, the low (high) made after it.
        top = max(range(len(today)), key=lambda i: today[i].high if up else -today[i].low)
        after = today[top:] if top < len(today) - 1 else today[-4:]
        edge = min(b.low for b in after) if up else max(b.high for b in after)
        far = today[top].high if up else today[top].low
        entry = bar.close
        depth = abs(far - edge)
        if top == len(today) - 1 and self.plan.yesterday_taken(side):
            return self._no("yesterday's level is taken; waiting for a pullback")
        stop = edge - entry * cfg.buffer_pct if up else edge + entry * cfg.buffer_pct
        risk = (entry - stop) * (1 if up else -1)
        if risk < entry * cfg.min_stop_pct:
            return self._no("stop too close")
        if risk > entry * cfg.max_stop_pct or depth <= 0:
            return self._no("stop too far")
        ahead = self._ahead(side, entry)
        if ahead and abs(ahead[0][1] - entry) < MIN_R * risk:
            return self._no("less than 1:3 to the next level")
        if not ahead:  # above (below) every known level: nothing is in the way
            ahead = [("open air", entry + (1 if up else -1) * 10 * risk)]
        key = (now.date(), side, round(edge, 2))
        if key in self.used:
            return None                       # this pullback was already traded
        self.used = {k for k in self.used if k[0] == now.date()} | {key}
        return self._setup("pullback", side, now, entry, stop, (min(edge, entry), max(edge, entry)), next(b.ts for b in after if (b.low if up else b.high) == edge), 5, ahead, volume,
                           {"pattern": shape[1] if shape and shape[0] == side else None})

    def _no(self, reason: str) -> None:
        self.why_not[reason] += 1

    def _trend(self, tf) -> str | None:
        d = self.direction.read()[tf].direction
        return {"up": "CE", "down": "PE"}.get(d)

    def _institutions(self, side: str, today: dt.date) -> bool | None:
        """The last published day before this one: today's figures come out after the close."""
        days = [d for d in self.fii_dii if d < today and (today - d).days <= 5]
        if not days:
            return None
        return (sum(self.fii_dii[max(days)]) > 0) == (side == "CE")

    def _positions(self, side: str, today: dt.date) -> bool | None:
        """FII hold more bought index futures than usual (calls) or fewer (puts), as of the last session before today."""
        now, usual = long_share(self.fii_positions, today)
        return None if now is None or usual is None else (now > usual) == (side == "CE")


def long_share(positions: dict, before: dt.date) -> tuple[float | None, float | None]:
    """The last published share before this day, and the average of the 20 before it."""
    days = sorted(d for d in positions if d < before)
    if not days or (before - days[-1]).days > 5:
        return None, None
    earlier = [positions[d] for d in days[-21:-1]]
    return positions[days[-1]], sum(earlier) / len(earlier) if len(earlier) >= 10 else None
