"""Figures from NSE's own chain for NIFTY, 18 December 2026, expiry 22 December."""
import datetime as dt

from pie_trader.auto.options import OptionContract, bs_exact
from pie_trader.live.chain import read_chain

NSE = {  # strike: (call price, call contracts, put price, put contracts)
    25600: (215.10, 61924, 44.10, 146356), 25700: (146.10, 72888, 75.10, 146987), 25750: (119.10, 46580, 96.50, 63950),
    25800: (93.05, 137090, 121.30, 98955), 25900: (55.00, 120934, 182.20, 27409), 26000: (29.65, 204037, 258.80, 39212)}


def chain(units=65, before=None):
    side = lambda price, oi: {"price": price, "oi": oi * units, "volume": 10 * units}
    rows = [{"strike": k, "call": side(cp, co), "put": side(pp, po)} for k, (cp, co, pp, po) in NSE.items()]
    return read_chain("NIFTY", 65, 25728.55, dt.date(2026, 12, 22), dt.datetime(2026, 12, 18, 15, 30), rows, before or {})


def test_reads_like_the_exchange():
    r = chain()
    assert r["resistance"] == 26000 and r["support"] == 25700
    assert r["strikes"][25700]["CE"]["oi"] == 72888          # units became contracts
    assert chain(units=1)["strikes"][25700]["CE"]["oi"] == 72888
    assert abs(r["strikes"][25750]["CE"]["iv"] - 11.15) < 1.5  # NSE shows 11.15
    assert abs(r["strikes"][25750]["PE"]["iv"] - 8.91) < 1.5
    assert 0.4 < r["strikes"][25750]["CE"]["delta"] < 0.6 and r["strikes"][25750]["PE"]["delta"] < 0
    assert r["helps"] == "PE" and not r["change_known"] and r["strikes"][25700]["CE"]["change"] is None


def test_change_since_the_day_before_shows_who_moved():
    before = {(k, "CE"): co * 65 for k, (_, co, _, _) in NSE.items()} | {(k, "PE"): po * 65 * 0.8 for k, (_, _, _, po) in NSE.items()}
    before = {k: round(v / 65) * 65 for k, v in before.items()}
    r = chain(before=before)
    assert r["change_known"] and r["today_helps"] == "CE" and r["strikes"][25700]["PE"]["change"] == 146987 - round(146987 * 0.8)


def test_missing_sides_and_prices_do_not_break_it():
    r = read_chain("NIFTY", 65, 25728.55, dt.date(2026, 12, 22), dt.datetime(2026, 12, 18, 15, 30),
                   [{"strike": 25700, "call": None, "put": {"price": 0, "oi": 0, "volume": 0}}], {})
    assert r["max_pain"] is None and r["put_call_ratio"] is None and r["helps"] is None


def test_gamma_exposure_is_signed_by_side_and_changes_sign_between_them():
    spot, expiry, at = 25728.55, dt.date(2026, 12, 22), dt.datetime(2026, 12, 18, 15, 30)
    price = lambda k, opt: {"price": bs_exact(spot, OptionContract("NIFTY", expiry, k, opt), at, 0.12), "volume": 65}
    # Puts are held below the market, calls above it.
    rows = [{"strike": k, "call": {**price(k, "CE"), "oi": 65 * (100 if k > spot else 1)}, "put": {**price(k, "PE"), "oi": 65 * (1 if k > spot else 100)}} for k in range(25300, 26151, 50)]
    g = read_chain("NIFTY", 65, spot, expiry, at, rows, {})["gamma"]
    assert all((v < 0) == (k < spot) for k, v in g["strikes"].items() if v) and abs(g["total"] - sum(g["strikes"].values())) < 1
    assert 25600 < g["flip"] < 25850
    only_puts = [{"strike": r["strike"], "call": None, "put": r["put"]} for r in rows]
    assert read_chain("NIFTY", 65, spot, expiry, at, only_puts, {})["gamma"]["flip"] is None
    assert read_chain("NIFTY", 65, spot, expiry, at, [], {})["gamma"] is None
