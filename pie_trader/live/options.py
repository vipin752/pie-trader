"""The option chart: live prices of every strike, and which one to buy."""
from __future__ import annotations

import datetime as dt
from collections import deque
from dataclasses import dataclass, field

from ..auto.candles import Candle
from ..auto.options import OptionContract, bs_exact, bs_price
from .plan_eligibility import ONLY_ON_EXPIRY, eligibility

MIN_RISK_PCT = 6.0       # a closer stop is hit by ordinary movement, and charges eat the gain
MAX_RISK_PCT = 10.0      # entry ₹100 → stop no lower than ₹90
MAX_SPREAD_PCT = 3.0
MAX_IN_THE_MONEY = 0.012  # of the index: 300 points at 25,000
NEAR = 0.008             # of the index: strikes this close show what option writers do
WRITERS_AGAINST = 0.01   # and their shift must be more than this share of the open interest our way
WRITERS_MINUTES = 30
MAX_AGE = dt.timedelta(seconds=10)


@dataclass
class OptionCandle(Candle):
    oi: float = 0.0      # open interest at its end; 0 when not known


@dataclass
class Writers:
    """What option writers did in the last 30 minutes. Writing puts holds the market up, writing calls holds it down."""
    shift: float         # share of the open interest: above 0 they moved towards calls winning
    pcr: float           # put against call open interest

    def support(self, side: str) -> bool:
        return (self.shift if side == "CE" else -self.shift) > WRITERS_AGAINST


def writers(spot: float, before: dict, now: dict) -> Writers | None:
    """before, now: (strike, CE or PE) → open interest. None when it is not known on both sides."""
    change, total = {"CE": 0.0, "PE": 0.0}, {"CE": 0.0, "PE": 0.0}
    for (strike, opt), oi in now.items():
        old = before.get((strike, opt), 0)
        if oi > 0 and old > 0 and abs(strike - spot) <= spot * NEAR:
            change[opt] += oi - old
            total[opt] += oi
    if not total["CE"] or not total["PE"]:
        return None
    return Writers((change["PE"] - change["CE"]) / (total["CE"] + total["PE"]), total["PE"] / total["CE"])


def greeks(spot: float, c: OptionContract, now: dt.datetime, iv: float) -> dict:
    """Per unit: price change for one index point (delta), change of delta for one point (gamma),
    what an hour costs (theta), and one point of volatility (vega)."""
    p, h = (lambda s, t=now, v=iv: bs_exact(s, c, t, v)), spot * 0.001
    return {"delta": round((p(spot + h) - p(spot - h)) / (2 * h), 3), "gamma": round((p(spot + h) - 2 * p(spot) + p(spot - h)) / h ** 2, 5),
            "theta_hour": round(p(spot, now + dt.timedelta(hours=1)) - p(spot), 2), "vega": round(p(spot, now, iv + 0.01) - p(spot), 2), "iv": round(iv * 100, 1)}


@dataclass
class _Quote:
    ltp: float
    bid: float
    ask: float
    at: dt.datetime
    minutes: deque = field(default_factory=lambda: deque(maxlen=200))  # (minute, last price, open interest)
    candle: OptionCandle | None = None


@dataclass
class Pick:
    contract: OptionContract
    entry: float
    stop: float
    expiry_day: bool = False      # a contract that ends today: only as 1:10
    detail: dict = field(default_factory=dict)

    @property
    def risk_pct(self) -> float:
        return (self.entry - self.stop) / self.entry * 100


def strikes_to_try(setup, listed) -> list[float]:
    """In the money, at the last 15-minute higher high (calls) or lower low (puts), then deeper.
    Deeper strikes follow the index more closely, so the same stop is a smaller part of their price.
    When the market hardly moves: at the money first."""
    sign = 1 if setup.side == "CE" else -1
    depth = lambda k: sign * (setup.entry - k)
    if not listed:
        return []
    money = min(listed, key=lambda k: abs(k - setup.entry))
    inside = sorted((k for k in listed if k != money and 0 < depth(k) <= setup.entry * MAX_IN_THE_MONEY), key=depth)
    if setup.quiet:
        return [money, *inside]
    if setup.strike_level is None or not inside:
        return inside
    start = min(inside, key=lambda k: (abs(k - setup.strike_level), depth(k)))
    return inside[inside.index(start):]


class OptionBook:
    def __init__(self):
        self.quotes: dict[OptionContract, _Quote] = {}
        self.finished: list[tuple[OptionContract, Candle]] = []

    def on_tick(self, symbol: str, expiry: dt.date, strike: float, opt: str, ltp: float, bid: float, ask: float, at: dt.datetime, oi: float = 0):
        if ltp <= 0:
            return
        contract = OptionContract(symbol, expiry, strike, opt)
        q = self.quotes.setdefault(contract, _Quote(ltp, bid, ask, at))
        q.ltp, q.bid, q.ask, q.at = ltp, bid, ask, at
        minute = at.replace(second=0, microsecond=0)
        if q.minutes and q.minutes[-1][0] == minute:
            q.minutes[-1] = (minute, ltp, oi)
        else:
            q.minutes.append((minute, ltp, oi))
        if q.candle and q.candle.ts == minute:
            k = q.candle
            k.high, k.low, k.close, k.oi = max(k.high, ltp), min(k.low, ltp), ltp, oi
        else:
            if q.candle:
                self.finished.append((contract, q.candle))
            q.candle = OptionCandle(minute, ltp, ltp, ltp, ltp, oi=oi)

    def take_finished(self, before: dt.datetime) -> list[tuple[OptionContract, Candle]]:
        """Every strike's candles that ended by `before`, once each."""
        for c, q in self.quotes.items():
            if q.candle and q.candle.ts < before:
                self.finished.append((c, q.candle))
                q.candle = None
        out, self.finished = self.finished, []
        return out

    def pick(self, setup, now: dt.datetime) -> tuple[Pick | None, str]:
        """The first of strikes_to_try that passes every check, or why none does. On expiry day
        the contract that ends today comes first, for a 1:10 trade only; then next week's."""
        live = [(c, q) for c, q in self.quotes.items()
                if c.underlying == setup.symbol and c.opt == setup.side and c.expiry >= now.date() and now - q.at <= MAX_AGE]
        first = ""
        for expiry in sorted({c.expiry for c, _ in live})[:2]:
            today = expiry == now.date()
            if today and not eligibility(setup, True)[ONLY_ON_EXPIRY].eligible:
                continue
            pick, reason = self._pick(setup, now, {c.strike: (c, q) for c, q in live if c.expiry == expiry}, self.writers(setup, expiry, now), today)
            if pick:
                return pick, ""
            first = first or reason
            if not today:
                break
        return None, first or "No live option price."

    def _pick(self, setup, now, listed: dict, seen: Writers | None, today: bool) -> tuple[Pick | None, str]:
        why = writers_refuse(seen, setup.side)
        if why:
            return None, why
        reason = ""
        for k in strikes_to_try(setup, list(listed)):
            c, q = listed[k]
            pick, why = self._check(c, q, setup, now)
            if pick:
                pick.expiry_day = today
                pick.detail |= {"pcr": seen and round(seen.pcr, 2), "writers": seen and round(seen.shift * 100, 1)}
                return pick, ""
            reason = reason or f"{c.strike:g} {c.opt}: {why}"
        return None, reason or "No live price for a strike in the money."

    def writers(self, setup, expiry: dt.date, now: dt.datetime) -> Writers | None:
        then, before, after = now - dt.timedelta(minutes=WRITERS_MINUTES), {}, {}
        for c, q in self.quotes.items():
            if c.underlying == setup.symbol and c.expiry == expiry and q.minutes:
                after[c.strike, c.opt] = q.minutes[-1][2]
                # Early in the day: since its first price.
                before[c.strike, c.opt] = next((oi for m, _, oi in reversed(q.minutes) if m <= then and m.date() == now.date()),
                                               next((oi for m, _, oi in q.minutes if m.date() == now.date()), 0))
        return writers(setup.entry, before, after)

    def _check(self, c: OptionContract, q: _Quote, setup, now) -> tuple[Pick | None, str]:
        if q.bid > 0 and q.ask > 0 and (q.ask - q.bid) / q.ltp * 100 > MAX_SPREAD_PCT:
            return None, "the gap between buy and sell price is too wide."
        before = [p for m, p, _ in q.minutes if m <= setup.touched_at]
        if not before:
            return None, "its chart is too short to confirm."
        if not has_risen(before[-1], q.ltp):
            return None, f"{NOT_RISEN}."
        iv = implied_volatility(setup.entry, c, now, q.ltp)
        if iv is None:
            return None, "its price does not fit the index price."
        pick = Pick(c, q.ltp, bs_price(setup.stop, c, now, iv))
        if pick.risk_pct > MAX_RISK_PCT:
            return None, f"the stop risks {pick.risk_pct:.0f}% of its price; the most allowed is {MAX_RISK_PCT:.0f}%."
        if pick.stop >= pick.entry:
            return None, "no room for a stop."
        if pick.risk_pct < MIN_RISK_PCT:
            return None, f"the stop is only {pick.risk_pct:.1f}% away; ordinary movement would hit it."
        pick.detail = greeks(setup.entry, c, now, iv)
        return pick, ""


NOT_RISEN = "the option has not risen since price turned"


def has_risen(at_the_turn: float, now: float) -> bool:
    """The option must confirm the index: worth more than when price came back to the level."""
    return now > at_the_turn


def writers_refuse(seen: Writers | None, side: str) -> str:
    """Empty when the trade may go ahead. Not knowing what writers do is no reason to trade."""
    if seen is None:
        return "It is not known what option writers are doing, so there is no trade."
    return "" if seen.support(side) else "Option writers are not moving our way."


def implied_volatility(spot: float, c: OptionContract, now: dt.datetime, price: float) -> float | None:
    lo, hi = 0.01, 2.0
    if not bs_price(spot, c, now, lo) <= price <= bs_price(spot, c, now, hi):
        return None
    for _ in range(40):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if bs_price(spot, c, now, mid) < price else (lo, mid)
    return (lo + hi) / 2
