"""Reads an option chain the Java gateway fetched: volatility, delta, and where option writers sit.

It explains the market to the user. The rules for a trade are in options.py and do not use it.
"""
from __future__ import annotations

import datetime as dt

from ..auto.options import OptionContract
from .options import NEAR, greeks, implied_volatility, writers

SIDES = (("call", "CE"), ("put", "PE"))
CLEAR = 1.1   # one side's open interest must be this much larger to call it the stronger one


def _lots(values: list[float], lot: int) -> float:
    """What to divide by. Brokers send units, NSE's own page shows contracts; units are always whole lots."""
    known = [v for v in values if v]
    return lot if known and all(v % lot == 0 for v in known) else 1


def read_chain(symbol: str, lot: int, spot: float, expiry: dt.date, at: dt.datetime, rows: list[dict], before: dict) -> dict:
    """rows: [{"strike", "call": {"price", "volume", "oi"} or None, "put": …}].
    before: (strike, CE or PE) → open interest at the end of the day before, where it is known."""
    sides = [(r["strike"], opt, r[name]) for r in rows for name, opt in SIDES if r.get(name)]
    unit, traded, old_unit = _lots([s["oi"] for *_, s in sides], lot), _lots([s["volume"] for *_, s in sides], lot), _lots(list(before.values()), lot)
    old = {k: v / old_unit for k, v in before.items()}
    oi = {(k, opt): s["oi"] / unit for k, opt, s in sides}
    out: dict = {}
    for k, opt, s in sides:
        contract = OptionContract(symbol, expiry, k, opt)
        iv = implied_volatility(spot, contract, at, s["price"]) if s["price"] > 0 else None
        g = greeks(spot, contract, at, iv) if iv else {}
        out.setdefault(k, {})[opt] = {"oi": round(oi[k, opt]), "volume": round(s["volume"] / traded), "iv": g.get("iv"), "delta": g.get("delta"),
                                      "change": round(oi[k, opt] - old[k, opt]) if old.get((k, opt)) else None}
    total = {opt: sum(v for (_, o), v in oi.items() if o == opt) for _, opt in SIDES}
    near = {opt: sum(v for (k, o), v in oi.items() if o == opt and abs(k - spot) <= 2 * NEAR * spot) for _, opt in SIDES}
    wall = {opt: max((k for k, o in oi if o == opt and oi[k, o] > 0), key=lambda k: oi[k, opt], default=None) for _, opt in SIDES}
    strikes = sorted({k for k, _ in oi})
    paid = lambda end: sum(v * max(0, end - k if o == "CE" else k - end) for (k, o), v in oi.items())
    seen = writers(spot, old, oi)
    return {
        "strikes": out,
        "put_call_ratio": round(total["PE"] / total["CE"], 2) if total["CE"] else None,
        "max_pain": min(strikes, key=paid) if any(total.values()) else None,
        "resistance": wall["CE"], "support": wall["PE"],
        "near": {opt: round(v) for opt, v in near.items()},
        # More puts written near the market hold it up, which helps calls; more calls written do the opposite.
        "helps": "CE" if near["PE"] > near["CE"] * CLEAR else "PE" if near["CE"] > near["PE"] * CLEAR else None,
        "today_helps": None if seen is None else "CE" if seen.support("CE") else "PE" if seen.support("PE") else None,
        "change_known": seen is not None,
    }
