"""The liquidity map of one index (SMC/ICT), and the two charts of a trade.

It explains. Nothing here opens, changes or refuses a trade: the rules are in finder.py and options.py.
Everything is known at a closed candle, so the map of 10:40 is the same whether it is drawn at 10:40 or a month later.
"""
from __future__ import annotations

import datetime as dt

from ..auto.candles import Candle, resample
from ..auto.options import OptionContract
from ..auto.smc import SMC
from ..auto.structure import Structure
from .context import session

BACK = dt.timedelta(days=65)      # enough for the whole of last month
EQUAL = 0.0004                    # two highs (lows) this close, as a share of the price, are one pool
OPENING = 15                      # minutes of the opening range
RETEST = 12                       # five-minute candles in which a crossed level is taken back, or lost for good
FRESH = dt.timedelta(minutes=3)
SESSIONS = {1: "First session", 2: "Second session", 3: "Third session"}
MINUTE = dt.timedelta(minutes=1)


def _box(candles: list[Candle]) -> tuple[float, float] | None:
    return (max(c.high for c in candles), min(c.low for c in candles)) if candles else None


def _what_happened(price: float, top: bool, later: list[Candle]) -> dict:
    """OPEN until price trades through it. A close back inside is a sweep; only closes beyond it mean it is broken. A swept level
    that later stays behind the price for as long is broken too, and says so: BROKEN with `swept_at`."""
    for i, c in enumerate(later):
        if not (c.high > price if top else c.low < price):
            continue
        for k, after in enumerate(later[i:i + RETEST]):
            if after.close < price if top else after.close > price:
                beyond = 0
                for x in later[i + k + 1:]:
                    beyond = beyond + 1 if (x.close > price if top else x.close < price) else 0
                    if beyond == RETEST:
                        return {"state": "BROKEN", "at": later[later.index(x) - RETEST + 1].ts.isoformat(), "swept_at": c.ts.isoformat()}
                return {"state": "SWEPT", "at": c.ts.isoformat(), "back_at": after.ts.isoformat(), "candles": k}
        return {"state": "BROKEN" if len(later) - i >= RETEST else "TESTING", "at": c.ts.isoformat()}
    return {"state": "OPEN"}


def _levels(minutes: list[Candle], five: list[Candle], day: dt.date, closes: dict[dt.date, float]) -> list[dict]:
    earlier, now = [c for c in minutes if c.ts.date() < day], [c for c in minutes if c.ts.date() == day]
    week_of, month_of = lambda d: d.isocalendar()[:2], lambda d: (d.year, d.month)
    start = dt.datetime.combine(day, dt.time(9, 15))
    found: list[tuple[str, float, bool, dt.datetime]] = []

    def pair(name, candles, known_from):
        box = _box(candles)
        if box:
            found.extend([(f"{name} high", box[0], True, known_from), (f"{name} low", box[1], False, known_from)])

    if earlier:
        last = earlier[-1].ts.date()
        pair("Previous day", [c for c in earlier if c.ts.date() == last], start)
        for name, of in (("Previous week", week_of), ("Previous month", month_of)):
            keys = {of(c.ts.date()) for c in earlier} - {of(day)}
            if keys:
                pair(name, [c for c in earlier if of(c.ts.date()) == max(keys)], start)
    opened = start + dt.timedelta(minutes=OPENING)
    if now and now[-1].ts + MINUTE >= opened:
        pair("Opening range", [c for c in now if c.ts < opened], opened)
    running = session(now[-1].ts.time()) if now else None
    for n, name in SESSIONS.items():
        part = [c for c in now if session(c.ts.time()) == n]
        if part and n != running:
            pair(name, part, part[-1].ts + MINUTE)
    today = [c for c in five if c.ts.date() == day]
    out = [{"name": n, "price": round(p, 2), "side": "BSL" if top else "SSL", **_what_happened(p, top, [c for c in today if c.ts >= since])}
           for n, p, top, since in found]
    if earlier:
        out.append({"name": "Previous day close", "price": round(closes.get(earlier[-1].ts.date(), earlier[-1].close), 2), "side": None, "state": "REFERENCE"})
    return out


def _pools(chart: Structure) -> list[dict]:
    """Swings nobody has traded through yet. Two or more at one price are equal highs or lows."""
    out = []
    for swings, side in ((chart.highs, "BSL"), (chart.lows, "SSL")):
        groups: list[list] = []
        for s in sorted((s for s in swings if not s.taken), key=lambda s: s.price):
            if groups and s.price - groups[-1][0].price <= EQUAL * s.price:
                groups[-1].append(s)
            else:
                groups.append([s])
        for g in groups:
            price = max(s.price for s in g) if side == "BSL" else min(s.price for s in g)
            out.append({"side": side, "price": round(price, 2), "touches": len(g), "equal": len(g) > 1,
                        "since": chart.candles[min(s.idx for s in g)].ts.isoformat()})
    return out


def _over(z, chart: Structure) -> bool:
    """A zone that was turned round by a close through it, and then closed through again the other way, counts for nothing."""
    turned = False
    for c in chart.candles[z.created_idx + 1:]:
        if not turned:
            turned = c.close < z.bottom if z.direction == "up" else c.close > z.top
        elif c.close > z.top if z.direction == "up" else c.close < z.bottom:
            return True
    return False


def _zones(smc: SMC, chart: Structure) -> list[dict]:
    """Order blocks and fair value gaps. A close through the far side turns them round (breaker block, inverse gap);
    an order block that price came back into and that held is a mitigation block."""
    out = []
    for z in smc.obs + smc.fvgs:
        if z.invalidated and _over(z, chart):
            continue
        gap, side = z.kind == "FVG", "CE" if z.direction == "up" else "PE"
        if z.invalidated:
            kind, side, state = "Inverse fair value gap" if gap else "Breaker block", "PE" if side == "CE" else "CE", "TURNED"
        elif gap:
            kind, state = "Fair value gap", "FILLED" if z.filled else "PARTLY FILLED" if z.mitigated else "OPEN"
        else:
            kind, state = ("Mitigation block", "HELD") if z.mitigated else ("Order block", "OPEN")
        out.append({"kind": kind, "side": side, "top": round(z.top, 2), "bottom": round(z.bottom, 2), "state": state,
                    "since": chart.candles[z.created_idx].ts.isoformat()})
    return out


def _events(chart: Structure, day: dt.date) -> list[dict]:
    """Breaks and sweeps of this day. A change of character on a large candle (displacement) is a market structure shift."""
    out = []
    for e in chart.events:
        c = chart.candles[e.idx]
        if c.ts.date() != day:
            continue
        before = chart.candles[max(0, e.idx - 20):e.idx]
        usual = sum(x.high - x.low for x in before) / len(before) if before else 0
        large = usual > 0 and abs(c.close - c.open) > 1.5 * usual
        kind = {"BOS": "Break of structure", "CHOCH": "Market structure shift" if large else "Change of character", "SWEEP": "Liquidity sweep"}[e.kind]
        out.append({"at": c.ts.isoformat(), "kind": kind, "side": "CE" if e.direction == "up" else "PE", "level": round(e.level, 2), "displacement": large})
    return out


def _range(smc: SMC, price: float) -> dict | None:
    r = smc.dealing_range()
    if not r or r[1] <= r[0]:
        return None
    low, high = r
    part = lambda a: round(low + a * (high - low), 2)
    return {"low": part(0), "high": part(1), "middle": part(0.5), "where": "ABOVE" if price > high else "BELOW" if price < low else "DISCOUNT" if price <= (low + high) / 2 else "PREMIUM",
            "ote_calls": [part(0.21), part(0.38)], "ote_puts": [part(0.62), part(0.79)]}


def _sequence(chart: Structure) -> str:
    if len(chart.highs) < 2 or len(chart.lows) < 2:
        return "not clear"
    higher, lower = chart.highs[-1].price > chart.highs[-2].price, chart.lows[-1].price < chart.lows[-2].price
    return ("expanding" if lower else "higher highs and higher lows") if higher else ("lower highs and lower lows" if lower else "narrowing")


def read_map(symbol: str, minutes: list[Candle], day: dt.date, closes: dict[dt.date, float] | None = None) -> dict | None:
    """`minutes`: one-minute candles of the weeks before and of this day, oldest first, and none later."""
    if not minutes or minutes[-1].ts.date() != day:
        return None
    end, price = minutes[-1].ts + MINUTE, minutes[-1].close
    closed = {tf: [c for c in resample(minutes, tf) if c.ts + dt.timedelta(minutes=tf) <= end] for tf in (15, 5)}
    charts = {}
    for tf, bars in closed.items():
        chart = Structure(2, 2)
        smc = SMC(chart, gap_required=True)
        for c in bars:
            smc.update(c, chart.update(c))
        charts[tf] = chart, smc
    chart, smc = charts[15]
    near = lambda p: abs(p - price)
    levels, pools = _levels(minutes, closed[5], day, closes or {}), sorted(_pools(chart), key=lambda p: near(p["price"]))[:12]
    ahead = lambda side: sorted({x["price"] for x in pools + levels if x["side"] == side and x.get("state", "OPEN") == "OPEN"
                                 and (x["price"] > price if side == "BSL" else x["price"] < price)}, key=near)[:3]
    return {"symbol": symbol, "day": day.isoformat(), "at": end.isoformat(), "price": round(price, 2),
            "levels": levels, "pools": pools, "zones": sorted(_zones(smc, chart), key=lambda z: near((z["top"] + z["bottom"]) / 2))[:10],
            "events": _events(charts[5][0], day), "range": _range(smc, price),
            "structure": {"15": _sequence(chart), "5": _sequence(charts[5][0])}, "targets": {"CE": ahead("BSL"), "PE": ahead("SSL")}}


def _rows(candles: list[Candle]) -> list[list]:
    return [[c.ts.isoformat(), round(c.open, 2), round(c.high, 2), round(c.low, 2), round(c.close, 2)] for c in candles]


def _freshness(last: dt.datetime | None, now: dt.datetime) -> str:
    if last is None:
        return "MISSING"
    if last.date() != now.date() or not dt.time(9, 15) <= now.time() < dt.time(15, 30):
        return "HISTORICAL"
    return "LIVE" if now - last <= FRESH else "STALE"


def two_charts(store, symbol: str, now: dt.datetime, contract: OptionContract | None = None, until: dt.datetime | None = None) -> dict:
    """The index and one option, from the minutes that are stored. Without a contract: the first strike in the money
    on the side of the last break. `until`: as it was at that moment, for a card of the past."""
    until = min(until or now, now)
    minutes = [c for c in store.candles(symbol, until - BACK) if c.ts + MINUTE <= until]
    if not minutes:
        return {"error": f"No {symbol} prices are stored yet. Connect Angel One once, and this page fills."}
    day = minutes[-1].ts.date()
    view, options = read_map(symbol, minutes, day, store.official_closes(symbol)), store.option_day(symbol, day)
    if contract is None and options:
        side = next((e["side"] for e in reversed(view["events"]) if e["kind"] != "Liquidity sweep"), "CE")
        expiry = min(c.expiry for c in options)
        inside = [c for c in options if c.expiry == expiry and c.opt == side and (c.strike < view["price"] if side == "CE" else c.strike > view["price"])]
        contract = min(inside, key=lambda c: abs(c.strike - view["price"]), default=None)
    chart = sorted((c for t, c in options.get(contract, {}).items() if t + MINUTE <= until), key=lambda c: c.ts)
    last, option_last = minutes[-1].ts, chart[-1].ts if chart else None
    apart = None if option_last is None else round(abs((last - option_last).total_seconds()) / 60)
    name = contract and f"{contract.strike:g} {contract.opt}"
    checks = [
        {"name": "Index chart", "state": _freshness(last, now), "note": f"last minute {last:%H:%M}"},
        {"name": "Option chart", "state": _freshness(option_last, now), "note": f"last minute {option_last:%H:%M}" if option_last else "no prices of this option are stored"},
        {"name": "Same time", "state": "MISSING" if apart is None else "PASS" if apart <= 2 else "FAIL", "note": None if apart is None else f"{apart} minutes apart"},
        {"name": "Contract", "state": "MISSING" if contract is None else "PASS" if contract.expiry >= day else "FAIL", "note": name and f"{name}, ends {contract.expiry:%d %b %Y}"},
    ]
    return {**view, "index": _rows(resample([c for c in minutes if c.ts.date() == day], 5)),
            "option": {"name": name, "expiry": contract.expiry.isoformat(), "candles": _rows(resample(chart, 5))} if contract else None,
            "options": [f"{k:g} {o}" for k, o in sorted({(c.strike, c.opt) for c in options if contract and c.expiry == contract.expiry})],
            "checks": checks, "both": all(c["state"] in ("LIVE", "PASS") for c in checks)}
