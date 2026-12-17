"""Runs the chart engine over past candles and trades the option, not the index.

No minute history of every strike exists for free, so each option is priced from
the index and India VIX. On three days with real strikes (2019, 2020, 2021) the
usual error after 30 minutes was 1 to 2% of the option's price.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

from ..auto.candles import Candle
from ..auto.options import OptionContract, bs_price
from .context import Vix
from .finder import Finder, FinderConfig, Setup
from .options import MAX_RISK_PCT, MIN_RISK_PCT, strikes_to_try
from .plays import DAY_END, PLAYS, _Leg

IV_PER_VIX = 0.9          # at-the-money weekly volatility against India VIX, from those three days
COST = 1.0                # ₹ per unit for the spread and charges, in and out together
WEEKLY_FROM = dt.date(2019, 2, 11)
TUESDAY_FROM = dt.date(2025, 8, 28)


def expiry_after(day: dt.date) -> dt.date:
    """The next NIFTY expiry: monthly, then weekly on Thursdays, then on Tuesdays. Holidays are not moved."""
    d = day + dt.timedelta(days=((1 if day >= TUESDAY_FROM else 3) - day.weekday()) % 7 or 7)
    if day < WEEKLY_FROM:
        while (d + dt.timedelta(days=7)).month == d.month:
            d += dt.timedelta(days=7)
    return d


@dataclass
class Trade:
    setup: Setup
    contract: OptionContract | None
    entry: float = 0.0
    stop: float = 0.0
    why_not: str = ""
    result: dict = field(default_factory=dict)   # play → R after costs, whether the target was hit, when it ended


class _Open:
    def __init__(self, trade: Trade, vix: float):
        self.t, self.vix = trade, vix
        self.legs = {n: _Leg(steps, n > 3) for n, steps in PLAYS.items() if n in trade.setup.plays}

    def update(self, c: Candle, vix: float, broken: set) -> bool:
        t, end = self.t, c.ts + dt.timedelta(minutes=1)
        iv = max(vix, 5) / 100 * IV_PER_VIX
        risk = t.entry - t.stop
        r = lambda spot: (bs_price(spot, t.contract, end, iv) - t.entry) / risk
        worst, best = sorted((r(c.low), r(c.high)))
        for n in list(self.legs):
            done = self.legs[n].update(worst, best, r(c.close), end.time() >= DAY_END, t.setup.side in broken)
            if done:
                t.result[n] = {"r": round(done["r"] - COST / risk, 2), "hit": done["hit"], "end": end}
                del self.legs[n]
        return not self.legs


def _choose(s: Setup, vix: float, touched: float) -> Trade:
    """The same checks as OptionBook.pick, on modelled prices."""
    iv, reason = max(vix, 5) / 100 * IV_PER_VIX, ""
    expiry, middle = expiry_after(s.found_at.date()), round(s.entry / 50) * 50
    for strike in strikes_to_try(s, [middle + 50 * k for k in range(-8, 9)]):
        c = OptionContract(s.symbol, expiry, strike, s.side)
        entry, stop = bs_price(s.entry, c, s.found_at, iv), bs_price(s.stop, c, s.found_at, iv)
        if entry <= bs_price(touched, c, s.touched_at, iv):
            reason = reason or "the option has not risen"
        elif (entry - stop) / entry * 100 > MAX_RISK_PCT:
            reason = reason or "the stop risks over 10% of the option price"
        elif (entry - stop) / entry * 100 < MIN_RISK_PCT:
            reason = reason or "the stop is too close"
        else:
            return Trade(s, c, entry, stop)
    return Trade(s, None, why_not=reason or "no room for a stop")


def run(symbol: str, candles: list[Candle], vix: Vix, cfg: FinderConfig | None = None, prepare=None) -> list[Trade]:
    """Every setup over these candles, with what its option would have made. Nothing looks ahead."""
    finder, running, trades, close = Finder(symbol, cfg, vix=vix), [], [], {}
    if prepare:
        prepare(finder)
    for c in candles:
        if close and next(iter(close)).date() != c.ts.date():
            close.clear()
            running.clear()      # the day's last candles were missing
        close[c.ts] = c.close
        found, level = finder.on_candle(c), vix.at(c.ts)
        running = [o for o in running if not o.update(c, level or o.vix, finder.broken)]
        for s in found:
            if level is None:
                trades.append(Trade(s, None, why_not="India VIX is not known"))
                continue
            t = _choose(s, level, close.get(s.touched_at, s.entry))
            trades.append(t)
            if t.contract:
                running.append(_Open(t, level))
    return trades


def summary(trades: list[Trade]) -> str:
    taken = [t for t in trades if t.contract]
    lines = [f"Setups found: {len(trades)}. Option bought: {len(taken)}."]
    for play in PLAYS:
        done = [t.result[play] for t in taken if play in t.result]
        if done:
            lines.append(f"1:{play}: {len(done)} trades, target reached {sum(r['hit'] for r in done)} times, "
                         f"average {sum(r['r'] for r in done) / len(done):+.2f}R after costs")
    if len(taken) < 100:
        lines.append("Fewer than 100 trades: too few to trust the averages.")
    return "\n".join(lines)
