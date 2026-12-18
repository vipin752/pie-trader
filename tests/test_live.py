import datetime as dt
import json
import os
import random
import uuid

import pytest

pytest.importorskip("psycopg2")
from live_data import minutes
from pie_trader.auto.candles import Candle
from pie_trader.auto.smc import SMC
from pie_trader.auto.structure import Structure, Swing
from pie_trader.auto.options import OptionContract, bs_price
from pie_trader.live import backtest
from pie_trader.live.dayplan import CHARTS, DayPlan
from pie_trader.live.patterns import pattern
from pie_trader.live.context import Flow, Today, Vix, candle_bias, mood, session
from pie_trader.live.finder import WEIGHTS, Bars, Finder, Levels, Setup, Trail
from pie_trader.live.options import OptionBook, OptionCandle, implied_volatility, strikes_to_try, writers
from pie_trader.live.plays import MIN_HISTORY, Outcome, probabilities
from pie_trader.live.selector import WAIT, advantage, select
from pie_trader.live.service import Intelligence, replay
from pie_trader.live.store import Store
from pie_trader.live.volume import VolumeSpread

T = dt.datetime(2026, 12, 16, 10, 0)


def setup(side="CE", entry=100.0, stop=90.0, at=T, evidence=None, far=250.0):
    return Setup("NIFTY", side, at, entry, stop, (90.5, 95.0), at - dt.timedelta(minutes=10), 3, ("Yesterday high", 140.0),
                 ("Last week high", far), evidence or {k: True for k in WEIGHTS})


def follow(s, *candles):
    """candles: (low, high, close); the rest of the day stays at the last close."""
    o, t = Outcome(s), s.found_at
    while True:
        low, high, close = candles[0] if candles else (close, close, close)
        candles = candles[1:]
        done = o.update(Candle(t, close, high, low, close))
        if done:
            return done
        t += dt.timedelta(minutes=1)


# ── the plays, with entry 100 and stop 90 (1R = 10) ──
def test_play_1_to_3_books_one_lot_at_1_to_2_and_two_at_1_to_3():
    r = follow(setup(), (99, 111, 110), (109, 121, 120), (119, 131, 130))
    assert r["3"] == {"r": round((2 + 3 + 3) / 3, 2), "hit": True}


def test_the_first_stop_costs_one_r_and_after_1_to_1_nothing():
    assert follow(setup(), (89, 101, 95))["3"] == {"r": -1.0, "hit": False}
    for n in ("3", "6", "10"):
        assert follow(setup(), (99, 111, 110), (99, 105, 100))[n] == {"r": 0.0, "hit": False}


def test_after_booking_at_1_to_2_the_stop_stays_at_the_buying_price():
    assert follow(setup(), (99, 121, 120), (101, 119, 112), (100, 112, 105))["3"] == {"r": round(2 / 3, 2), "hit": False}


def test_1_to_6_books_3_2_1_lots_and_1_to_10_books_3_5_1_1():
    r = follow(setup(), (99, 131, 130), (129, 161, 160), (159, 201, 200))
    assert r["6"] == {"r": round((3 * 3 + 2 * 5 + 6) / 6, 2), "hit": True}
    assert r["10"] == {"r": round((3 * 3 + 5 * 5 + 8 + 10) / 10, 2), "hit": True}


def test_what_is_booked_is_kept_and_the_stop_stays_at_the_buying_price():
    r = follow(setup(), (99, 131, 130), (129, 151, 150), (99, 149, 105))
    assert r["6"] == {"r": round((3 * 3 + 2 * 5) / 6, 2), "hit": False}
    assert r["10"] == {"r": round((3 * 3 + 5 * 5) / 10, 2), "hit": False}


def test_a_put_is_the_mirror_image_and_a_candle_that_touches_both_counts_as_a_loss():
    assert follow(setup("PE", 100, 110), (69, 101, 70))["3"]["hit"]
    assert follow(setup(), (89, 140, 130))["3"] == {"r": -1.0, "hit": False}


def test_the_day_end_closes_what_is_left_and_a_gap_uses_the_next_open():
    assert follow(setup(), (99, 106, 105))["3"] == {"r": 0.5, "hit": False}
    o = Outcome(setup())
    assert o.update(Candle(T + dt.timedelta(days=1), 70, 75, 60, 65))["3"]["r"] == -1.0


def test_after_half_is_booked_the_three_minute_chart_ends_the_big_plays():
    o, t = Outcome(setup()), T
    def minute(low, high, close, broken=()):
        nonlocal t
        t += dt.timedelta(minutes=1)
        return o.update(Candle(t, close, high, low, close), set(broken))
    minute(99, 121, 120, {"CE"})                                    # nothing booked in 1:6 yet: it stays
    minute(119, 142, 141, {"PE"})                                   # half at 1:3; the other side's trail
    assert "6" not in o.result and o.result["3"]["hit"]
    minute(130, 141, 132, {"CE"})
    assert o.result["6"] == {"r": round((3 * 3 + 3 * 3.2) / 6, 2), "hit": False}
    assert "10" not in o.result                                     # it has booked 3 of 10 lots only


def trail(side, rows):
    """rows: (low, high, close) of three-minute candles → indexes whose close broke the trail."""
    chart, tr, out = Structure(2, 2), Trail(side), []
    for i, (lo, hi, cl) in enumerate(rows):
        bar = Candle(T + dt.timedelta(minutes=3 * i), cl, hi, lo, cl)
        chart.update(bar)
        if tr.update(chart, bar):
            out.append(i)
    return out, tr.level


RISING = [(12, 14, 13), (11, 13, 12), (10, 12, 11), (12, 14, 13), (14, 16, 15), (15, 18, 17), (14, 17, 15), (13, 15, 14), (15, 17, 16), (17, 19, 18)]


def test_the_trail_is_the_last_higher_low_and_only_a_close_below_it_counts():
    assert trail("CE", RISING) == ([], 13)                          # lows 10 → 13
    assert trail("CE", RISING + [(12.5, 18, 14)]) == ([], 13)       # a wick through it is not enough
    assert trail("CE", RISING + [(12.5, 18, 12.9)])[0] == [10]
    mirror = [(40 - hi, 40 - lo, 40 - cl) for lo, hi, cl in RISING]
    assert trail("PE", mirror) == ([], 27) and trail("PE", mirror + [(22, 27.5, 27.1)])[0] == [10]
    assert trail("CE", mirror + [(22, 27.5, 27.1)]) == ([], None)   # no higher low, so no exit from the chart


# ── volume spread analysis ──
def vsa(volume, o, h, l, c, before=30):
    v = VolumeSpread()
    for k in range(before):
        v.update(Candle(T + dt.timedelta(minutes=3 * k), 100, 110, 100, 105, 1000))
    return v.update(Candle(T + dt.timedelta(minutes=3 * before), o, h, l, c, volume))


def test_volume_supports_a_wide_candle_that_closes_near_its_end():
    r = vsa(2600, 100, 120, 100, 119)
    assert r.strength == 2 and r.supports("CE") and not r.supports("PE")
    assert vsa(2600, 120, 120, 100, 101).supports("PE")
    assert vsa(5000, 100, 120, 100, 119).strength == 3
    assert not vsa(500, 100, 120, 100, 119).supports("CE")          # no volume behind it
    assert not vsa(5000, 100, 105, 100, 105).supports("CE")         # much volume, little movement
    assert not vsa(2600, 100, 120, 100, 109).supports("CE")         # closed in the middle


def test_rejection_candles_and_unknown_volume():
    assert vsa(1500, 118, 120, 100, 119).rejects == "CE" and vsa(1500, 101, 120, 100, 102).rejects == "PE"
    assert vsa(1500, 100, 120, 100, 119).rejects == ""
    assert vsa(0, 100, 120, 100, 119) is None and vsa(2600, 100, 120, 100, 119, before=10) is None


def test_the_busy_open_is_compared_with_other_opens():
    def opening(today):
        v = VolumeSpread()
        for day in range(8):
            for k in range(40):
                volume = (3000 if day < 7 else today) if k == 0 else 1000
                r = v.update(Candle(dt.datetime(2026, 12, 1 + day, 9, 15) + dt.timedelta(minutes=3 * k), 100, 110, 100, 109, volume))
                if day == 7:
                    return r
    assert opening(3000).strength == 0 and opening(9000).strength >= 1


# ── fair value gaps ──
@pytest.mark.parametrize("low,close,filled", [
    (104, 106, False),   # a wick into the gap
    (104, 104, True),    # the body closes in it
    (101, 106, True),    # a wick through all of it
])
def test_a_gap_is_ignored_once_filled(low, close, filled):
    for flip in (False, True):
        smc = SMC(Structure(2, 2))
        for i, (o, h, l, c) in enumerate([(100, 102, 99, 101), (101, 107, 101, 106), (106, 109, 105, 108), (108, 108, low, close)]):
            if flip:
                o, h, l, c = 300 - o, 300 - l, 300 - h, 300 - c
            bar = Candle(T + dt.timedelta(minutes=15 * i), o, h, l, c)
            smc.update(bar, smc.structure.update(bar))
        gap = smc.fvgs[0]
        assert gap.direction == ("down" if flip else "up") and gap.filled is filled


@pytest.mark.parametrize("candles,expected", [
    # (open, high, low, close); the break is at the last candle or the one before
    ([(100, 110, 99, 108), (108, 109, 104, 105), (105, 108, 104.5, 107.5), (109.5, 115, 109.4, 114)], (109, 104)),         # gap right after it
    ([(100, 110, 99, 108), (108, 109, 104, 105), (105, 106, 104.5, 105.5), (107, 112, 106, 111.5), (112, 118, 111, 117)], (106, 104.5)),  # shifted
    ([(100, 110, 99, 108), (108, 109, 104, 105), (105, 109, 104.5, 108.5), (108.5, 112, 108, 111.5), (111, 112, 108.5, 110)], None),       # no gap at all
])
def test_an_order_block_needs_a_gap(candles, expected):
    for flip in (False, True):
        st = Structure(1, 1)
        smc, i = SMC(st, gap_required=True), 0
        for o, h, l, c in [(100, 105, 98, 101)] + candles:
            if flip:
                o, h, l, c = 300 - o, 300 - l, 300 - h, 300 - c
            bar = Candle(T + dt.timedelta(minutes=15 * i), o, h, l, c)
            smc.update(bar, st.update(bar))
            i += 1
        want = None if expected is None else tuple(sorted((300 - expected[0], 300 - expected[1]), reverse=True)) if flip else expected
        assert (smc.obs and (smc.obs[0].top, smc.obs[0].bottom) or None) == want


# ── bias, sessions and VIX ──
def test_candle_bias_follows_a_close_and_turns_after_a_sweep():
    c = lambda h, l, close: Candle(T, close, h, l, close)
    day = c(110, 100, 105)
    assert [candle_bias(day, x) for x in (c(115, 104, 112), c(115, 104, 108), c(108, 95, 98), c(108, 95, 103), c(108, 102, 104), c(115, 95, 105))] \
        == ["CE", "PE", "PE", "CE", None, None]
    f = Flow()
    for d, (h, l, close) in ((14, (110, 100, 105)), (15, (115, 104, 112)), (16, (1, 1, 1))):
        f.update(Candle(dt.datetime(2026, 12, d, 9, 15), close, h, l, close))
    assert f.bias == {"day": "CE", "week": None, "month": None} and f.supports("CE") is None
    for bias, calls, puts in ((("CE",) * 3, True, False), (("PE",) * 3, False, True), (("CE", "CE", "PE"), False, False), (("CE", "CE", None), None, None), (("CE", "PE", None), False, False)):
        f.bias = dict(zip(("day", "week", "month"), bias))
        assert (f.supports("CE"), f.supports("PE")) == (calls, puts), bias


def test_sessions_and_vix():
    assert [session(dt.time(*t)) for t in ((9, 15), (10, 30), (10, 31), (12, 0), (13, 15), (14, 0), (15, 1))] == [1, 1, None, 2, None, 3, None]
    assert [mood(v) for v in (None, 15.9, 16.0, 21)] == [None, "normal", "aggressive", "aggressive"]
    v = Vix([Candle(T, 14, 14, 14, 14)])
    v.add(T + dt.timedelta(minutes=5), 17)
    assert (v.at(T - dt.timedelta(minutes=1)), v.at(T), v.at(T + dt.timedelta(hours=1)), v.at(T + dt.timedelta(days=1))) == (None, 14, 17, None)


def day(*path):
    t = Today()
    for hhmm, price in path:
        t.update(Candle(dt.datetime.combine(T.date(), dt.time(*divmod(hhmm, 100))), price, price, price, price))
    return lambda side, hhmm: t.supports(side, dt.datetime.combine(T.date(), dt.time(*divmod(hhmm, 100))))


def test_session_flow_open_low_high_then_a_pullback_that_holds():
    rising = [(915, 100), (925, 95), (1000, 110)]
    assert day(*rising)("CE", 1001) is True and day(*rising)("PE", 1001) is False
    assert day((915, 100), (925, 105), (1000, 90))("PE", 1001) is True           # open-high-low
    held = rising + [(1035, 112), (1200, 103), (1335, 113)]
    assert day(*held)("CE", 1336) is True and day(*held)("CE", 1315) is False     # between sessions
    assert day(*rising, (1035, 108), (1200, 94))("CE", 1201) is False             # the pullback broke the morning low
    assert day((915, 100))("CE", 920) is None


def test_live_vix_is_kept_by_the_minute():
    clock, store = [T], Memory()
    svc = Intelligence("NIFTY", store, lambda p: None, clock=lambda: clock[0])
    svc.on_index_price(100, T)
    svc.on_vix(15.2, T + dt.timedelta(seconds=20))
    clock[0] = T + dt.timedelta(minutes=1, seconds=3)
    svc.tick_clock()
    assert svc.finder.vix.at(clock[0]) == 15.2 and [c.close for c in store.saved] == [15.2, 100]


def charts_going(*ways):
    """The 1, 3, 5, 15 and 30-minute charts, each with its way."""
    out = {tf: Structure(2, 2) for tf in CHARTS}
    for chart, way in zip(out.values(), ways):
        chart.trend = way
    return out


def test_the_dashboard_gets_the_side_now_with_its_reasons():
    plan = DayPlan(Flow(), charts_going(*["none"] * 5))
    assert plan.view()["side"] is None and plan.view()["day"] is None and plan.view()["yesterday"] is None and plan.view()["confidence"] is None
    plan.charts = charts_going("down", "up", "up", "up", "up")
    plan.charts[5].highs, plan.charts[5].lows = [Swing(3, 114, "H")], [Swing(5, 111, "L")]
    plan.day, plan.before, plan.box, plan.open, plan.higher_high = T.date(), (110, 100), (115, 111), 112, 108
    plan.flow.bias = {"day": "PE", "week": "CE", "month": "CE"}
    up = plan.view()
    assert (up["side"], up["opening"], up["level"]) == ("CE", "CE", 108) and up["today"]["high"] == 115
    assert up["confidence"] == {"charts": 4, "of": 5, "larger": 2, "larger_against": 1, "opening": True}
    assert [c["way"] for c in up["charts"]] == ["PE", "CE", "CE", "CE", "CE"]
    assert up["charts"][2] == {"minutes": 5, "way": "CE", "behind": False, "up_above": 114, "down_below": 111}


def test_the_candle_being_made_tells_which_end_came_first():
    flow, day = Flow(), lambda n, o, h, l, c: [Candle(T.replace(day=1) + dt.timedelta(days=n, minutes=i), *p) for i, p in enumerate([(o, o, o, o), (l, l, l, l), (h, h, h, h), (c, c, c, c)])]
    for c in day(0, 100, 104, 90, 103) + day(1, 103, 120, 101, 118):
        flow.update(c)
    now = flow.running()
    assert now["month"] == {"open": 100, "high": 120, "low": 90, "close": 118, "first": "low"}
    assert now["day"] == {"open": 103, "high": 120, "low": 101, "close": 118, "first": "low"}


# ── probability is measured or absent ──
def history(n, hits, score=55):
    return [(score, {p: {"r": 2.0 if i < hits else -1.0, "hit": i < hits} for p in ("3", "6", "10")}) for i in range(n)]


def test_no_probability_without_enough_history():
    p = probabilities(history(MIN_HISTORY - 1, 20), 55)
    assert p["plays"] == {3: None, 6: None, 10: None}


def test_probability_comes_from_similar_setups_when_there_are_enough():
    p = probabilities(history(40, 10, 55) + history(40, 30, 80), 85)
    assert p["basis"] == "past setups scoring 70+" and p["plays"][3]["probability"] == 0.75
    assert p["plays"][3]["low"] < 0.75 < p["plays"][3]["high"]
    assert probabilities(history(40, 10, 55) + history(5, 5, 80), 85)["basis"] == "past setups"


def past(n, six, ten, three=0.0):
    """n finished setups; a little scatter, so that there is a range."""
    return [(20, {"3": {"r": three, "hit": False}, "6": {"r": six + (i % 3 - 1) * .1, "hit": False}, "10": {"r": ten + (i % 3 - 1) * .1, "hit": False}}) for i in range(n)]


def test_a_bigger_plan_needs_proof_on_the_same_setups():
    s = setup()                                                        # room for every plan
    assert s.plays == [3, 6, 10]
    assert select(s, [], False)["plan"] == select(s, past(29, 5, 9), False)["plan"] == 3, "too little history proves nothing"
    assert select(s, past(40, .01, -.5), False)["plan"] == 3, "the range still reaches zero"
    assert select(s, past(40, .5, .2), False)["plan"] == 6 and select(s, past(40, .5, .9), False)["plan"] == 10
    assert advantage(past(40, .5, .9, three=.5), 6)["average"] == 0


def test_without_room_on_expiry_day_or_with_a_refusal_the_selector_waits():
    near = setup(far=140.0)
    assert near.plays == [3] and select(near, past(40, .5, .9), False)["plan"] == 3, "no room for the bigger ones"
    assert select(setup(), [], True)["plan"] == 10 and select(near, [], True)["plan"] == WAIT
    no = select(setup(), [], False, "Option writers are not known.")
    assert no["plan"] == WAIT and no["why"] == "Option writers are not known."
    for plan in no["plans"].values():
        assert plan["for"] or plan["against"]


def test_every_piece_of_evidence_has_a_state_a_source_and_a_time():
    s = setup(evidence={**{k: True for k in WEIGHTS}, "volume_spread": None, "weekly_trend": False, "liquidity_sweep": False, "fii_dii": None})
    s.known = {"fii_dii": T.date() - dt.timedelta(days=9), "fii_positions": None}
    state = {i["name"]: i["state"] for i in s.items()}
    assert set(state) == set(WEIGHTS) and all(i["source"] and i["timeframe"] for i in s.items())
    assert (state["volume_spread"], state["weekly_trend"], state["liquidity_sweep"], state["fii_dii"]) == ("MISSING", "CONFLICTING", "AVAILABLE", "STALE")
    s.kind = "pullback"
    assert {i["name"]: i["state"] for i in s.items()}["order_block_15m"] == "NOT APPLICABLE"
    json.dumps(s.items())


def test_all_five_charts_take_part_and_one_with_missing_candles_has_no_say():
    f = Finder("N")
    cs = minutes(12, 3)
    for c in cs:
        f.on_candle(c)
    assert not any(f.plan.behind(tf) for tf in CHARTS) and set(f.plan.ways()) == {1, 3, 5, 15, 30}
    for tf in CHARTS:
        assert len(f.chart[tf].candles) == 12 * -(-375 // tf) - (375 % tf > 0)      # a half candle at 3:30 closes with the next morning
        f.chart[tf].trend = "up"
    assert f.plan.side() == "CE"
    f.chart[5].trend = "down"
    assert f.plan.side() == "CE"
    f.chart[30].trend = "down"
    assert f.plan.side() is None, "three of five are not enough"
    # An hour without prices in the middle of the next day.
    f, day = Finder("N"), [c for c in minutes(12, 3) if not (c.ts.date() == cs[-1].ts.date() and dt.time(10, 0) <= c.ts.time() < dt.time(11, 0))]
    for c in day:
        f.on_candle(c)
        if c.ts.date() == cs[-1].ts.date() and c.ts.time() == dt.time(11, 0):
            break
    assert f.plan.behind(5) and f.plan.ways()[5] is None


# ── the finder ──
@pytest.fixture(scope="module")
def year():
    out = []
    for seed in range(1, 6):
        cs = minutes(250, seed)
        f = Finder("NIFTY", fii_dii={cs[0].ts.date() + dt.timedelta(days=k): (500.0, -100.0) for k in range(400)})
        out += [(s, cs) for c in cs for s in f.on_candle(c)]
    return out


def test_every_setup_follows_the_plan(year):
    assert len(year) >= 20 and {s.side for s, _ in year} == {"CE", "PE"}
    for s, cs in year:
        up = s.side == "CE"
        assert (s.stop < s.zone[0] < s.entry + .01) if up else (s.stop > s.zone[1] > s.entry - .01)  # stop beyond the block or pullback
        assert abs(s.first_level[1] - s.entry) >= 3 * s.risk                                  # room for 1:3
        assert dt.time(9, 20) <= s.found_at.time() <= dt.time(14, 45)
        assert s.kind == "order_block" or s.timeframe == 5 and session(s.found_at.time())
        assert s.evidence["fii_dii"] is (s.side == "CE")
        touched = [c for c in cs if s.touched_at <= c.ts < s.found_at]
        assert any(c.low <= s.zone[1] if up else c.high >= s.zone[0] for c in touched)        # price came back into it
        assert all(c.low > s.stop if up else c.high < s.stop for c in touched)
        assert touched[-1].close == s.entry                                                   # entry at a closed candle
        assert 0 < s.score <= 100 and 3 in s.plays


def test_setups_do_not_depend_on_later_candles():
    cs = minutes(80, 3)
    cut = len(cs) // 2
    changed = cs[:cut] + [Candle(c.ts, c.open + 500, c.high + 500, c.low + 500, c.close + 500) for c in cs[cut:]]
    ids = lambda data: [s.id for f in [Finder("N")] for c in data for s in f.on_candle(c) if c.ts < cs[cut].ts]
    assert ids(cs) == ids(changed)


def test_volume_is_evidence_only_when_it_is_known(year):
    assert all(s.evidence["volume_spread"] is None and s.volume is None for s, _ in year)
    rnd, seen = random.Random(1), []
    for seed in range(1, 6):
        f = Finder("NIFTY")
        for c in minutes(250, seed):
            seen += f.on_candle(Candle(c.ts, c.open, c.high, c.low, c.close, 1000 * rnd.lognormvariate(0, 0.7)))
    assert {s.evidence["volume_spread"] for s in seen} == {True, False} and all(s.volume["relative"] > 0 for s in seen)
    assert {s.evidence["fair_value_gap"] for s in seen if s.kind == "order_block"} == {True, False}
    assert all(s.context["vix"] is None and set(s.context["bias"]) == {"day", "week", "month"} for s in seen)
    assert {s.evidence["session_flow"] for s in seen} >= {True, False} and {s.evidence["bias"] for s in seen} <= {True, False, None}
    s = setup(evidence={k: None if k == "volume_spread" else True for k in WEIGHTS})
    assert (s.score, s.coverage) == (81, 81), "missing gives no points, and its weight goes to nobody"
    assert setup(evidence={k: True for k in WEIGHTS}).score == 100 and setup(evidence={k: k != "volume_spread" for k in WEIGHTS}).score == 81  # 85 of 105


def test_a_bar_with_one_unknown_minute_has_no_volume():
    def total(vs):
        bars = Bars(3)
        return [b for k, v in enumerate(vs) for b in bars.add(Candle(T + dt.timedelta(minutes=k), 1, 1, 1, 1, v))]
    assert total((5, 6, 7))[0].volume == 18 and total((5, 0, 7))[0].volume == 0 and total((0, 6, 7))[0].volume == 0


class Memory:
    """The store, without a database."""
    def __init__(self): self.saved = []
    def save_candles(self, _, cs): self.saved += cs
    def candles(self, *_): return []
    def fii_dii(self): return {}
    def fii_positions(self): return {}
    def outcomes(self, _): return []
    def replace_history(self, *_): pass
    def save_setup(self, *_, **__): pass
    def cards(self, *_): return []
    def last_setups(self, *_): return []
    def save_option_candles(self, rows): self.options = getattr(self, "options", []) + rows


def test_live_volume_comes_from_the_future_and_is_never_guessed():
    clock, store, t = [T], Memory(), dt.datetime(2026, 12, 16, 9, 15)
    svc = Intelligence("NIFTY", store, lambda p: None, clock=lambda: clock[0])
    def minute(k, total):
        at = t + dt.timedelta(minutes=k, seconds=30)
        svc.on_index_price(100, at)
        if total is not None:
            svc.on_future_volume(total, at)
        clock[0] = t + dt.timedelta(minutes=k + 1, seconds=3)
        svc.tick_clock()
    for k, total in ((0, 500), (1, 800), (2, None), (4, 2000), (5, 2100)):
        minute(k, total)
    assert [c.volume for c in store.saved] == [500, 300, 0, 0, 100]   # minute 3 is missing, so 4 cannot be known


def test_a_broken_trail_is_reported_at_the_close_live_and_in_replay():
    sent, clock, store = [], [T], Memory()
    svc = Intelligence("NIFTY", store, lambda p: None, sent.append, clock=lambda: clock[0])
    f, expected = Finder("NIFTY"), []
    for c in minutes(3, 4):
        f.on_candle(c)
        expected += [(side, (c.ts + dt.timedelta(minutes=1)).isoformat()) for side in f.broken]
        for price in (c.open, c.high, c.low, c.close):
            svc.on_index_price(price, c.ts)
        clock[0] = c.ts + dt.timedelta(minutes=1, seconds=3)
        svc.tick_clock()
    assert expected and [(m["side"], m["at"]) for m in sent] == expected
    assert all(dt.datetime.fromisoformat(m["at"]).minute % 3 == 0 for m in sent)


def test_levels_and_weekly_sweep():
    lv, day = Levels(), dt.datetime(2026, 12, 7, 9, 15)  # a Monday
    for k in range(5):
        lv.update(Candle(day + dt.timedelta(days=k), 100, 110 + k, 90 - k, 100))
    monday = day + dt.timedelta(days=7)
    assert lv.update(Candle(monday, 100, 101, 99, 100)) == []
    assert {(x.name, x.price) for x in lv.levels} == {("Yesterday high", 114), ("Yesterday low", 86), ("5-day high", 114),
                                                      ("5-day low", 86), ("Last week high", 114), ("Last week low", 86)}
    assert {x.name for x in lv.update(Candle(monday, 90, 92, 85, 88))} == {"Yesterday low", "5-day low", "Last week low"}
    assert lv.update(Candle(monday, 90, 92, 85, 88)) == []  # once


def test_bars_close_on_time_and_survive_a_missing_minute():
    b, t = Bars(3), dt.datetime(2026, 12, 16, 9, 15)
    got = [[x.close for x in b.add(Candle(t + dt.timedelta(minutes=m), m, m, m, m))] for m in (0, 1, 2, 3, 4, 6)]
    assert got == [[], [], [2], [], [], [4]]


# ── the option chart ──
EXP = dt.date(2026, 12, 22)


def book(spot_then, spot_now, iv=0.12, age=0, strikes=(25900, 25950, 26000, 26050, 26100), expiry=EXP, opt="CE"):
    b = OptionBook()
    for k in strikes:
        c = OptionContract("NIFTY", expiry, k, opt)
        for spot, at in ((spot_then, T - dt.timedelta(minutes=11)), (spot_now, T - dt.timedelta(seconds=age))):
            p = bs_price(spot, c, at, iv)
            b.on_tick("NIFTY", expiry, k, opt, p, p - 0.2, p + 0.2, at)
    return b


def ready(*args, **kw):
    """A book with both sides, where option writers moved towards calls."""
    b = book(*args, **kw)
    b.quotes |= book(*args, opt="PE", **kw).quotes
    return with_oi(b, puts=120_000, calls=100_000)


def index_setup(stop, level=None, quiet=False, side="CE"):
    s = setup(side, entry=26010.0, stop=stop)
    s.strike_level, s.quiet = level, quiet
    return s


def test_picks_the_first_strike_in_the_money_whose_stop_is_within_ten_percent():
    pick, why = ready(25990, 26010).pick(index_setup(25988.0), T)
    assert why == "" and pick.contract.strike == 25950 and 6 <= pick.risk_pct <= 10 and not pick.expiry_day
    wide, _ = ready(25980, 26010, strikes=range(25700, 26101, 50)).pick(index_setup(25971.0), T)
    assert 25700 <= wide.contract.strike < 25950 and wide.risk_pct <= 10      # 25950 would risk more than 10%


LISTED = [25600 + 50 * k for k in range(17)]


@pytest.mark.parametrize("level,quiet,side,first", [
    (25810, False, "CE", 25800), (25830, False, "CE", 25850),   # at the 15-minute higher high
    (25825, False, "CE", 25850),                                # halfway: the one nearer the market
    (26200, False, "CE", 25950), (None, False, "CE", 25950),    # the level is not in the money
    (25000, False, "CE", 25700),                                # far away: no deeper than 1.2%
    (25810, True, "CE", 26000),                                 # a quiet market: at the money
    (26210, False, "PE", 26200), (25900, False, "PE", 26050)])
def test_the_strike_comes_from_the_fifteen_minute_level(level, quiet, side, first):
    tries = strikes_to_try(index_setup(0, level, quiet, side), LISTED)
    assert tries[0] == first
    assert tries[1:] == sorted(tries[1:], reverse=side == "CE")      # then only deeper ones
    assert strikes_to_try(index_setup(0, level, quiet, side), []) == []


@pytest.mark.parametrize("b,stop,why", [
    (OptionBook, 25988.0, "No live option price"),
    (lambda: book(25990, 26010, age=11), 25988.0, "No live option price"),
    (lambda: ready(25990, 26010), 26000.0, "ordinary movement"),
    (lambda: book(25990, 26010), 25988.0, "not known what option writers"),
    (lambda: book(25990, 26010, expiry=T.date()), 25988.0, "not known what option writers"),
    (lambda: ready(26040, 26010), 25988.0, "has not risen"),
    (lambda: ready(25990, 26010), 25900.0, "the most allowed is 10%"),
])
def test_refuses_and_says_why(b, stop, why):
    pick, reason = b().pick(index_setup(stop), T)
    assert pick is None and why in reason


def with_oi(b, puts, calls, at=T, before=100_000):
    """Every strike had `before` contracts 40 minutes ago, and these now."""
    for c, q in b.quotes.items():
        q.minutes.appendleft((at - dt.timedelta(minutes=40), 1, before))
        q.minutes[-1] = (*q.minutes[-1][:2], puts if c.opt == "PE" else calls)
    return b


def both(expiry=EXP):
    b = book(25990, 26010, expiry=expiry)
    b.quotes |= book(25990, 26010, expiry=expiry, opt="PE").quotes
    return b


def test_option_writers_must_move_our_way():
    ask = lambda b, s=None: b.pick(s or index_setup(25988.0), T)
    ok, _ = ask(with_oi(both(), puts=120_000, calls=100_000))
    assert ok.contract.strike == 25950 and ok.detail["pcr"] == 1.2 and ok.detail["writers"] > 1
    assert 0.5 < ok.detail["delta"] < 0.7 and ok.detail["gamma"] > 0 and ok.detail["theta_hour"] < 0 and ok.detail["vega"] > 0
    assert ask(with_oi(both(), puts=100_000, calls=120_000)) == (None, "Option writers are not moving our way.")
    assert ask(with_oi(both(), puts=100_000, calls=100_000))[0] is None
    assert "not known" in ask(with_oi(both(), puts=120_000, calls=0))[1]   # one side unknown: no trade
    assert writers(26000, {(26000, "CE"): 100, (26000, "PE"): 100, (27000, "CE"): 1}, {(26000, "CE"): 100, (26000, "PE"): 150, (27000, "CE"): 900}).shift == 0.2


def test_expiry_day_buys_todays_contract_only_as_1_to_10():
    strikes = {"strikes": range(25700, 26101, 50), "expiry": T.date()}
    today = lambda: with_oi(_both_of(strikes), puts=120_000, calls=100_000)
    far = index_setup(25992.0)                                            # room for 1:10
    pick, why = today().pick(far, T)
    assert pick and pick.expiry_day and pick.contract.expiry == T.date(), why
    near = index_setup(25992.0)
    near.far_level = ("Yesterday high", 26010 + 5 * near.risk)
    assert today().pick(near, T)[0] is None
    b = today()
    b.quotes |= with_oi(both(), puts=120_000, calls=100_000).quotes      # next week's is there too
    assert b.pick(index_setup(25988.0), T)[0].contract.expiry in (T.date(), EXP)
    near = index_setup(25988.0)
    near.far_level = ("Yesterday high", 26010 + 5 * near.risk)
    assert b.pick(near, T)[0].contract.expiry == EXP


def _both_of(kw):
    b = book(25990, 26010, **kw)
    b.quotes |= book(25990, 26010, opt="PE", **kw).quotes
    return b


def test_implied_volatility_round_trip():
    c = OptionContract("NIFTY", EXP, 26000, "PE")
    assert implied_volatility(26010, c, T, bs_price(26010, c, T, 0.14)) == pytest.approx(0.14, abs=0.002)
    assert implied_volatility(26010, c, T, 0.01) is None


def test_every_strike_gets_its_own_chart():
    clock, store = [T], Memory()
    svc = Intelligence("NIFTY", store, lambda p: None, clock=lambda: clock[0])
    for second, price in ((0, 100), (20, 108), (40, 97), (59, 103), (61, 104)):
        at = T + dt.timedelta(seconds=second)
        svc.on_index_price(26000, at)
        svc.on_option_price(EXP, 26000, "CE", price, price, price, at)
    svc.on_option_price(EXP, 26100, "PE", 80, 80, 80, T + dt.timedelta(seconds=62))
    clock[0] = T + dt.timedelta(minutes=2, seconds=3)
    svc.tick_clock()
    assert [(o.strike, o.opt, c.open, c.high, c.low, c.close) for o, c in store.options] \
        == [(26000, "CE", 100, 108, 97, 103), (26000, "CE", 104, 104, 104, 104), (26100, "PE", 80, 80, 80, 80)]


# ── past candles, trading the option ──
def test_expiry_days():
    d = dt.date
    assert [backtest.expiry_after(x) for x in (d(2018, 6, 5), d(2018, 6, 28), d(2021, 6, 4), d(2021, 6, 10), d(2025, 8, 28), d(2026, 12, 16), d(2026, 12, 22))] \
        == [d(2018, 6, 28), d(2018, 7, 26), d(2021, 6, 10), d(2021, 6, 17), d(2025, 9, 2), d(2026, 12, 22), d(2026, 12, 29)]


def test_the_option_trade_follows_the_plan_after_costs():
    s = setup(entry=26010.0, stop=25984.0, far=26500.0)
    t = backtest._choose(s, 14, 25990.0)
    assert t.contract.strike == 25950 and 0 < (t.entry - t.stop) / t.entry <= 0.10
    risk = t.entry - t.stop
    up = backtest._Open(t, 14)
    assert up.update(Candle(T, 26010, 26400, 26005, 26390), 14, set())
    assert t.result[3]["hit"] and t.result[3]["r"] == pytest.approx(8 / 3 - backtest.COST / risk, abs=0.01)
    lost = backtest._choose(s, 14, 25990.0)
    backtest._Open(lost, 14).update(Candle(T, 26010, 26012, 25900, 25905), 14, set())
    assert lost.result[3]["r"] == pytest.approx(-1 - backtest.COST / risk, abs=0.01)
    assert backtest._choose(setup(entry=26010.0, stop=25800.0), 14, 25990.0).why_not.startswith("the stop risks")


def test_a_run_never_looks_ahead_and_needs_vix():
    cs = minutes(120, 1)
    vix = Vix([Candle(c.ts, 14, 14, 14, 14) for c in cs])
    cfg = backtest.FinderConfig(major_levels_only=True, refined_stop=True)
    key = lambda ts: [(t.setup.id, t.entry, t.result) for t in ts if t.setup.found_at.date() < cs[len(cs) // 2].ts.date()]
    all_ = backtest.run("N", cs, vix, cfg)
    assert key(all_) and key(all_) == key(backtest.run("N", cs[:len(cs) // 2], vix, cfg))
    assert {t.why_not for t in backtest.run("N", cs, Vix(), cfg)} == {"India VIX is not known"}
    assert "Setups found" in backtest.summary(all_)


# ── the whole service on a real database: set PIE_TEST_DB_URL ──
@pytest.fixture
def store():
    url = os.environ.get("PIE_TEST_DB_URL", "")
    if not url.startswith("postgresql://"):
        pytest.skip("PIE_TEST_DB_URL is not set")
    Store(url)
    return Store(url)  # creating the tables twice is safe


def test_live_prices_give_the_same_setups_as_replay_and_are_remembered(store):
    name, plans, clock = f"T{uuid.uuid4().hex[:8]}", [], [None]
    cs = minutes(120, 1)
    split = next(i for i, c in enumerate(cs) if c.ts.date() > cs[0].ts.date() + dt.timedelta(days=70) and c.ts.time() == dt.time(9, 15))
    clock[0] = cs[split].ts
    svc = Intelligence(name, store, plans.append, clock=lambda: clock[0])
    assert svc.cards()["cards"] == []
    svc.on_history(cs[:split], last=True)

    for c in cs[split:]:
        for second, price in ((1, c.open), (15, c.high), (30, c.low), (59, c.close)):
            clock[0] = c.ts + dt.timedelta(seconds=second)
            svc.on_index_price(price, clock[0])
        clock[0] = c.ts + dt.timedelta(minutes=1, seconds=3)
        svc.tick_clock()
    assert store.candles(name) == [Candle(c.ts, c.open, c.high, c.low, c.close) for c in cs]

    finished, _ = replay(name, cs)
    expected = [s for s, _ in finished if s.found_at > cs[split].ts]
    assert expected
    days = {s.found_at.date() for s in expected}
    cards = [c for d in days for c in store.cards(name, d)]
    assert {c["id"] for c in cards} == {s.id for s in expected}
    assert all(c["outcome"] and c["card"]["reason"] == "No live option price." for c in cards) and plans == []

    store.save_candles(name, [Candle(cs[0].ts, 1, 1, 1, 1, 900)])
    store.save_candles(name, [cs[0]])  # a reload without volume keeps the volume already known
    assert store.candles(name)[0].volume == 900 and store.candles(name)[0].close == cs[0].close
    contract = OptionContract(name, EXP, 26000, "CE")
    store.save_option_candles([(contract, OptionCandle(T, 1, 2, 0.5, 1.5))])
    store.save_option_candles([(contract, OptionCandle(T, 9, 9, 9, 9, oi=700))])    # only the missing open interest is added
    assert store.option_day(name, T.date()) == {contract: {T: OptionCandle(T, 1, 2, 0.5, 1.5, oi=700)}}
    assert store._run(lambda cur: cur.execute("SELECT count(*) FROM option_candles WHERE symbol = %s", (name,)) or cur.fetchone()) == (1,)
    again = Intelligence(name, store, plans.append, clock=lambda: clock[0])  # a restart
    assert len(again.outcomes) == len(finished)
    store._run(lambda cur: cur.execute("UPDATE setups SET outcome = NULL WHERE source = 'live' AND symbol = %s", (name,)))
    again.rebuild()  # the service had stopped before these ended
    assert all(c["outcome"] for d in days for c in store.cards(name, d))


def test_a_confirmed_setup_becomes_a_plan(store):
    plans, now = [], T + dt.timedelta(microseconds=uuid.uuid4().int % 900000)
    store._run(lambda cur: cur.execute("DELETE FROM setups WHERE symbol = 'NIFTY' AND source = 'live' AND found_at::date = %s", (T.date(),)))  # an earlier run's
    svc = Intelligence("NIFTY", store, plans.append, clock=lambda: T)
    s = setup(entry=26010.0, stop=25988.0, at=now)
    svc._found(s)
    assert plans == []  # no live option price yet
    svc.book = ready(25990, 26010)
    svc._found(s)
    plan = json.loads(json.dumps(plans[0]))
    assert plan["option"] == "25950 CE" and plan["expiry"] == "2026-12-22" and plan["play"] == 3 and plan["planId"] == s.id
    assert plan["stop"] < plan["entry"]
    second = setup(entry=26010.0, stop=25988.0, at=now + dt.timedelta(minutes=10))
    svc._found(second)
    again = Intelligence("NIFTY", store, plans.append, clock=lambda: T)    # and after a restart
    again.book = svc.book
    again._found(setup(entry=26010.0, stop=25988.0, at=now + dt.timedelta(minutes=15)))
    assert len(plans) == 1, "one trade per session"
    cards = {c["id"]: c["card"] for c in store.cards("NIFTY", now.date())}
    assert "already had its trade" in cards[second.id]["reason"] and cards[s.id]["option_detail"]["delta"] > 0.5
    card = cards[s.id]
    assert card["targets"]["3"] == pytest.approx(plan["entry"] + 3 * (plan["entry"] - plan["stop"]), abs=0.01)


def test_an_index_that_is_only_watched_is_never_bought(store):
    plans, now = [], T + dt.timedelta(microseconds=uuid.uuid4().int % 900000)
    svc = Intelligence("NIFTY", store, plans.append, clock=lambda: T, trades=False)
    svc.traded_in.clear()
    svc.book = ready(25990, 26010)
    s = setup(entry=26010.0, stop=25988.0, at=now)
    svc._found(s)
    card = {c["id"]: c["card"] for c in store.cards("NIFTY", now.date())}[s.id]
    assert plans == [] and not card["traded"] and card["option"] == "25950 CE" and card["reason"].startswith("Watch only")


def test_news_and_fii_futures_are_saved(store):
    from pie_trader.live.news import Headline
    h = Headline("https://a.in/" + uuid.uuid4().hex, "Mint", "RBI keeps rates", dt.datetime(2099, 1, 1), ["RBI"])
    store.save_news([h, h])
    store.save_news([h])
    assert store.news(1) == [{"url": h.url, "source": "Mint", "title": "RBI keeps rates", "published_at": "2099-01-01T00:00:00", "about": ["RBI"]}]
    store._run(lambda cur: cur.execute("DELETE FROM news WHERE url = %s", (h.url,)))
    store.save_fii_positions({dt.date(1999, 1, 1): 40.5})
    store.save_fii_positions({dt.date(1999, 1, 1): 41.5})
    assert store.fii_positions()[dt.date(1999, 1, 1)] == 41.5


def test_fii_dii_is_saved(store):
    store.save_fii_dii(dt.date(2026, 12, 15), -1200.5, 900)
    store.save_fii_dii(dt.date(2026, 12, 15), -1300, 950)
    assert store.fii_dii()[dt.date(2026, 12, 15)] == (-1300, 950)


def test_the_plays_are_the_ones_the_java_gateway_trades():
    import json
    from pathlib import Path
    from pie_trader.live.plays import PLAYS
    shared = json.loads((Path(__file__).parents[1] / "contracts/plays.json").read_text())
    for lots, plays in shared["plays"].items():
        for play, expected in plays.items():
            left, mine = int(lots), []
            for at, share, stop in PLAYS[int(play)]:
                n = left if stop is None else round(share * int(lots))
                left -= n
                mine.append([at, n, stop])
            assert expected == mine and left == 0
    assert {p for plays in shared["plays"].values() for p in plays} == {str(n) for n in PLAYS}


# ── the day's side, and candlestick patterns ──
def bars(*rows):
    return [Candle(T + dt.timedelta(minutes=5 * i), o, h, l, c) for i, (o, h, l, c) in enumerate(rows)]


@pytest.mark.parametrize("rows,expected", [
    ([(110, 111, 99, 100), (99, 100, 97, 98.5), (99, 108, 98, 107)], ("CE", "morning star")),
    ([(100, 111, 99, 110), (111, 113, 110, 111.5), (111, 112, 102, 103)], ("PE", "evening star")),
    ([(105, 106, 103, 104), (104, 105, 100, 101), (100.5, 106, 100, 105)], ("CE", "bullish engulfing")),
    ([(95, 97, 94, 96), (96, 100, 95, 99), (99.5, 100, 94, 95)], ("PE", "bearish engulfing")),
    ([(105, 106, 103, 104), (104, 105, 101, 102), (102, 102.5, 97, 102.4)], ("CE", "hammer")),
    ([(95, 97, 94, 96), (96, 99, 95, 98), (98, 103, 97.6, 97.8)], ("PE", "shooting star")),
    ([(100, 101, 99, 100.5)] * 3, None), ([(100, 101, 99, 100.5)] * 2, None), ([(100, 100, 100, 100)] * 3, None)])
def test_candlestick_patterns(rows, expected):
    assert pattern(bars(*rows)) == expected


def day_plan(ways, opens, levels=((25900, 25950), (25700, 25750))):
    """Yesterday: high 26000, low 25600. 15-minute highs and lows as given, oldest first."""
    charts = charts_going(*ways)
    chart = charts[15]
    chart.highs = [Swing(i, p, "H") for i, p in enumerate(levels[0])]
    chart.lows = [Swing(i, p, "L") for i, p in enumerate(levels[1])]
    p = DayPlan(Flow(), charts)
    p.update(Candle(T - dt.timedelta(days=1), 25800, 26000, 25600, 25800))
    p.update(Candle(T.replace(hour=9, minute=15), opens, opens + 5, opens - 5, opens))
    return p


@pytest.mark.parametrize("ways,side", [
    (["up"] * 5, "CE"), (["down"] * 5, "PE"), (["none", "up", "up", "up", "up"], "CE"), (["down", "down", "up", "down", "down"], "PE"),
    (["up", "up", "up", "down", "down"], None), (["up", "up", "up", "none", "none"], None), (["none"] * 5, None)])
@pytest.mark.parametrize("opens", [25960, 25800, 25590])     # above the old level, between, below
@pytest.mark.parametrize("larger", ["CE", "PE", None])
def test_four_of_five_charts_give_the_side_and_nothing_larger_stops_it(ways, side, opens, larger):
    p = day_plan(ways, opens)
    p.flow.bias = dict.fromkeys(("day", "week", "month"), larger)
    assert p.side() == side


def test_the_strike_level_is_the_last_higher_high_and_lower_low():
    p = day_plan(["up"] * 5, 25960, ((25900, 25950, 25920), (25750, 25700, 25720)))
    assert p.strike_level("CE") == 25950 and p.strike_level("PE") == 25700
    assert not p.yesterday_taken("CE")
    p.update(Candle(T, 25990, 26001, 25980, 25985))
    assert p.yesterday_taken("CE") and not p.yesterday_taken("PE")


def test_only_the_side_of_the_charts_is_traded_and_never_in_the_first_five_minutes():
    for seed in (1, 2):
        f = Finder("N")
        for c in minutes(120, seed):
            for s in f.on_candle(c):
                assert s.side == f.plan.side() and s.found_at.time() >= dt.time(9, 20) and session(s.found_at.time())
                assert s.strike_level == f.plan.strike_level(s.side)
                assert s.entry > s.strike_level if s.side == "CE" else s.entry < s.strike_level     # cleared
                assert [x for x in s.plays if x > 3] == [] or abs(s.far_level[1] - s.entry) >= 6 * s.risk
