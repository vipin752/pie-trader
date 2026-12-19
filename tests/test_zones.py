import datetime as dt

import pytest

from live_data import minutes
from pie_trader.auto.candles import Candle
from pie_trader.live import tiers, zones
from pie_trader.live.liquidity import _what_happened, read_map

T = dt.datetime(2026, 12, 16, 9, 15)
STEP = dt.timedelta(minutes=15)


def bar(i, o, h, l, c):
    return Candle(T + i * STEP, o, h, l, c)


def life(kind, up, bars, top=110.0, bottom=100.0):
    z, seen = zones.Zone(kind, up, top, bottom, T, T, "test"), []
    for b in bars:
        z.update(b, b.ts + STEP)
        seen.append((z.name, z.state, z.touches))
    return z, seen


def test_the_life_of_an_order_block():
    z, seen = life("ORDER_BLOCK", True, [
        bar(1, 120, 125, 115, 120),      # away
        bar(2, 120, 121, 108, 112),      # first touch
        bar(3, 112, 113, 106, 112),      # still the same visit
        bar(4, 112, 140, 111, 135),      # leaves
        bar(5, 120, 121, 105, 118),      # second touch
        bar(6, 110, 111, 95, 98),        # a body closes through: breaker, speaks for sellers
        bar(7, 98, 99, 90, 92),          # away
        bar(8, 92, 103, 91, 95),         # comes back into it from below
        bar(9, 95, 115, 94, 112),        # closes back above: reclaimed
        bar(10, 112, 113, 96, 97),       # through again: over
        bar(11, 97, 120, 90, 100)])
    assert seen[:5] == [("Order block", "FRESH", 0), ("Mitigation block", "TOUCHED", 1), ("Mitigation block", "TOUCHED", 1), ("Mitigation block", "TOUCHED", 1), ("Mitigation block", "TOUCHED", 2)]
    assert [s[:2] for s in seen[5:]] == [("Breaker block", "TURNED")] * 3 + [("Reclaimed block", "RECLAIMED"), ("Reclaimed block", "ENDED"), ("Reclaimed block", "ENDED")]
    assert seen[7][2] == 1 and z.ended == T + 11 * STEP and not z.shown("15")["side"] == "PE"


def test_a_wick_is_no_break_and_a_gap_turns_once():
    _, seen = life("ORDER_BLOCK", False, [bar(1, 95, 130, 94, 105)])
    assert seen == [("Mitigation block", "TOUCHED", 1)]
    _, gap = life("GAP", True, [bar(1, 115, 116, 105, 112), bar(2, 112, 113, 99, 104), bar(3, 104, 105, 90, 95), bar(4, 95, 120, 94, 111)])
    assert [g[1] for g in gap] == ["TOUCHED", "FILLED", "TURNED", "ENDED"]


def test_a_chart_gives_the_same_zones_whatever_comes_later():
    cs = minutes(60, 4)
    at = cs[len(cs) // 2].ts
    bars, step = zones.frame_bars([c for c in cs if c.ts < at], "15")
    more, _ = zones.frame_bars(cs, "15")
    early = zones.Chart(bars, step)
    again = zones.Chart([b for b in more if b.ts + step <= at], step)
    key = lambda ch: [(z.kind, z.up, z.created, z.top, z.state, z.touches) for z in ch.zones]
    assert key(early) and key(early) == key(again)
    assert all(z.known >= z.created + step for z in early.zones)
    v = zones.view("NIFTY", cs, "15")
    assert all(z["bottom"] < z["top"] and z["state"] != "ENDED" for z in v["zones"]) and v["parent"] == "60"
    assert {s["name"] for s in v["swings"]} <= {"HH", "HL", "LH", "LL"}


def day(d, high, low, close):
    return Candle(dt.datetime.combine(d, dt.time(9, 15)), close, high, low, close)


def test_long_liquidity_sweep_break_and_what_is_not_stored():
    q3 = [day(dt.date(2026, 7, 1) + dt.timedelta(days=k), 28000 - k, 25000 + k, 26500) for k in range(92)]
    q4 = [day(dt.date(2026, 10, 1), 26600, 26400, 26500), day(dt.date(2026, 10, 2), 25500, 24900, 25200), day(dt.date(2026, 10, 5), 25600, 25100, 25500)]
    rows = {r["name"]: r for r in zones.long_liquidity(q3 + q4, dt.date(2026, 10, 5))}
    low = rows["Previous quarter low"]
    assert (low["price"], low["state"], low["at"], low["whole"]) == (25000, "SWEPT", "2026-10-02", True)
    assert low["confirmed"] is None, "a sweep alone confirms nothing"
    assert rows["Previous quarter high"]["state"] == "OPEN"
    gone = {r["name"]: r for r in zones.long_liquidity(q3 + [day(dt.date(2026, 10, 1), 25000, 24500, 24600)], dt.date(2026, 10, 1))}
    assert gone["Previous quarter low"]["state"] == "BROKEN"
    assert not rows["Previous half-year high"]["whole"] if "Previous half-year high" in rows else True


def test_a_swept_level_that_stays_behind_is_broken():
    b = lambda i, h, l, c: Candle(T + dt.timedelta(minutes=5 * i), c, h, l, c)
    swept = [b(0, 112, 105, 108)]
    assert _what_happened(110, True, swept + [b(i, 115, 111, 113) for i in range(1, 12)])["state"] == "SWEPT"
    broken = _what_happened(110, True, swept + [b(i, 115, 111, 113) for i in range(1, 13)])
    assert broken["state"] == "BROKEN" and broken["swept_at"][11:16] == "09:15" and broken["at"][11:16] == "09:20"


def setup_card(cs, up=True):
    c = cs[-1]
    stop = c.close * (0.999 if up else 1.001)
    return {"id": "x", "side": "CE" if up else "PE", "found_at": (c.ts + dt.timedelta(minutes=1)).isoformat(), "detail": {"entry": c.close, "stop": stop, "plays": [3], "evidence": {}, "volume": None}, "card": {}}


@pytest.mark.parametrize("up", [True, False])
def test_tiers_come_from_real_levels_and_never_from_later_prices(up):
    cs = minutes(60, 4)
    cut = [c for c in cs if c.ts < dt.datetime.combine(cs[-1].ts.date(), dt.time(11, 0))]
    card = setup_card(cut, up)
    p = tiers.plan("NIFTY", card, cut)
    assert p == tiers.plan("NIFTY", card, cs), "what came later changes nothing"
    assert [r["tier"] for r in p["rows"]] == list(tiers.NAMES)
    real = {t["price"] for t in tiers.targets("NIFTY", cut, up, card["detail"]["entry"], {})}
    for r in p["rows"]:
        assert r["available"] or r["reason"]
        if "price" in r:
            assert r["price"] in real and r["r"] >= 1 and (r["price"] > card["detail"]["entry"]) == up
    assert p["minutes_left"] == 250


def test_no_level_and_no_time_give_no_target():
    flat = [Candle(T.replace(hour=9, minute=15) + dt.timedelta(days=d, minutes=m), 100, 100.01, 99.99, 100) for d in range(2) for m in range(40)]
    p = tiers.plan("NIFTY", setup_card(flat), flat)
    assert all(not r["available"] and r["reason"] for r in p["rows"])
    late = tiers.moved(minutes(60, 4), dt.datetime.combine(minutes(60, 4)[-1].ts.date(), dt.time(15, 5)), True, 1000)
    assert late["reached"] == 0 and late["days"] >= 30


def test_pullbacks_have_a_name_and_the_figures_behind_it():
    five = lambda rows: [Candle(T + dt.timedelta(minutes=5 * i), *r) for i, r in enumerate(rows)]
    rise = [(100, 103, 100, 102), (102, 106, 102, 105), (105, 111, 105, 110), (110, 110, 107, 108)]
    strong = tiers.pullback(five(rise + [(108, 115, 107, 114.5)]), True, 114.5, 107, {"relative": 1.8})
    assert strong["kind"] == "Strong continuation pullback" and strong["depth_pct"] == 36 and strong["volume"] == 1.8
    assert tiers.pullback(five(rise + [(110, 110, 102, 103), (103, 106, 102, 105.5)]), True, 105.5, 102, None)["kind"] == "Deep pullback"
    assert tiers.pullback(five(rise + [(108, 109, 98, 99), (99, 103, 98, 102)]), True, 102, 98, None)["kind"] == "Reversal risk"
    assert "not known" in tiers.pullback(five(rise + [(108, 109, 98, 99)]), True, 99, 98, None)["why"][-1]
    assert tiers.pullback(five(rise[:2]), True, 105, 100, None)["kind"] == "No valid pullback confirmation"


def test_vwap_needs_the_volume_of_the_whole_day():
    cs = [Candle(T + dt.timedelta(minutes=m), 100, 102, 98, 100, 10 * (m + 1)) for m in range(10)]
    assert tiers.vwap(cs, T.date())["price"] == 100
    for c in cs[:3]:
        c.volume = 0
    assert tiers.vwap(cs, T.date()) is None


def test_price_outside_the_range_is_neither_premium_nor_discount():
    cs = minutes(60, 4)
    r = read_map("NIFTY", cs, cs[-1].ts.date())["range"]
    p = cs[-1].close
    if r:
        assert r["where"] == ("ABOVE" if p > r["high"] else "BELOW" if p < r["low"] else "DISCOUNT" if p <= r["middle"] else "PREMIUM")
