import datetime as dt
import json
import os
import uuid

import pytest

pytest.importorskip("psycopg2")
from live_data import minutes
from pie_trader.auto.candles import Candle
from pie_trader.auto.options import OptionContract, bs_price
from pie_trader.live.finder import WEIGHTS, Bars, Finder, Levels, Setup
from pie_trader.live.options import OptionBook, implied_volatility
from pie_trader.live.plays import MIN_HISTORY, Outcome, choose_play, probabilities
from pie_trader.live.service import Intelligence, replay
from pie_trader.live.store import Store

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
def test_play_1_to_3_books_a_third_at_1_to_2_and_the_rest_at_1_to_3():
    r = follow(setup(), (99, 111, 110), (109, 121, 120), (119, 131, 130))
    assert r["3"] == {"r": round(2 / 3 + 2, 2), "hit": True}


def test_the_first_stop_costs_one_r_and_after_1_to_1_nothing():
    assert follow(setup(), (89, 101, 95))["3"] == {"r": -1.0, "hit": False}
    for n in ("3", "6", "10"):
        assert follow(setup(), (99, 111, 110), (99, 105, 100))[n] == {"r": 0.0, "hit": False}


def test_after_booking_at_1_to_2_the_stop_is_at_1_to_1():
    assert follow(setup(), (99, 121, 120), (109, 119, 112))["3"] == {"r": round(2 / 3 + 2 / 3, 2), "hit": False}


def test_1_to_6_and_1_to_10_book_half_and_then_one_lot_at_a_time():
    r = follow(setup(), (99, 131, 130), (129, 161, 160), (159, 201, 200))
    assert r["6"] == {"r": round(3 / 2 + (4 + 5 + 6) / 6, 2), "hit": True}
    assert r["10"] == {"r": round(5 / 2 + (20 / 3 + 25 / 3 + 10) / 6, 2), "hit": True}


def test_a_lot_booked_between_half_and_the_target_is_kept_when_the_price_turns():
    r = follow(setup(), (99, 131, 130), (129, 141, 140), (100, 139, 105))
    assert r["6"] == {"r": round(3 / 2 + 4 / 6 + 2 / 6, 2), "hit": False}


def test_a_put_is_the_mirror_image_and_a_candle_that_touches_both_counts_as_a_loss():
    assert follow(setup("PE", 100, 110), (69, 101, 70))["3"]["hit"]
    assert follow(setup(), (89, 140, 130))["3"] == {"r": -1.0, "hit": False}


def test_the_day_end_closes_what_is_left_and_a_gap_uses_the_next_open():
    assert follow(setup(), (99, 106, 105))["3"] == {"r": 0.5, "hit": False}
    o = Outcome(setup())
    assert o.update(Candle(T + dt.timedelta(days=1), 70, 75, 60, 65))["3"]["r"] == -1.0


# ── probability is measured or absent ──
def history(n, hits, score=55):
    return [(score, {p: {"r": 2.0 if i < hits else -1.0, "hit": i < hits} for p in ("3", "6", "10")}) for i in range(n)]


def test_no_probability_without_enough_history():
    p = probabilities(history(MIN_HISTORY - 1, 20), 55)
    assert p["plays"] == {3: None, 6: None, 10: None} and choose_play([3, 6, 10], p) == 3


def test_probability_comes_from_similar_setups_when_there_are_enough():
    p = probabilities(history(40, 10, 55) + history(40, 30, 80), 85)
    assert p["basis"] == "past setups scoring 70+" and p["plays"][3]["probability"] == 0.75
    assert p["plays"][3]["low"] < 0.75 < p["plays"][3]["high"]
    assert probabilities(history(40, 10, 55) + history(5, 5, 80), 85)["basis"] == "past setups"


def test_the_play_that_earned_most_is_chosen_only_if_it_is_on_offer():
    h = [(55, {"3": {"r": .2, "hit": False}, "6": {"r": .9, "hit": True}, "10": {"r": 2, "hit": True}})] * 30
    assert choose_play([3, 6], probabilities(h, 55)) == 6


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
        assert (s.stop < s.zone[0] < s.entry) if up else (s.stop > s.zone[1] > s.entry)      # stop beyond the block
        assert abs(s.first_level[1] - s.entry) >= 3 * s.risk                                  # room for 1:3
        assert dt.time(9, 30) <= s.found_at.time() <= dt.time(14, 45)
        assert s.evidence["daily_trend"] is not False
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


def index_setup(stop):
    return setup(entry=26010.0, stop=stop)


def test_picks_the_nearest_strike_whose_stop_is_within_ten_percent():
    pick, why = book(25990, 26010).pick(index_setup(25995.0), T)
    assert why == "" and pick.contract.strike == 26000 and 0 < pick.risk_pct <= 10


@pytest.mark.parametrize("b,stop,why", [
    (OptionBook(), 25995.0, "No live option price"),
    (book(25990, 26010, age=11), 25995.0, "No live option price"),
    (book(25990, 26010, expiry=T.date()), 25995.0, "No live option price"),
    (book(26040, 26010), 25995.0, "has not risen"),
    (book(25990, 26010), 25900.0, "the most allowed is 10%"),
])
def test_refuses_and_says_why(b, stop, why):
    pick, reason = b.pick(index_setup(stop), T)
    assert pick is None and why in reason


def test_implied_volatility_round_trip():
    c = OptionContract("NIFTY", EXP, 26000, "PE")
    assert implied_volatility(26010, c, T, bs_price(26010, c, T, 0.14)) == pytest.approx(0.14, abs=0.002)
    assert implied_volatility(26010, c, T, 0.01) is None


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

    again = Intelligence(name, store, plans.append, clock=lambda: clock[0])  # a restart
    assert len(again.outcomes) == len(finished)
    store._run(lambda cur: cur.execute("UPDATE setups SET outcome = NULL WHERE source = 'live' AND symbol = %s", (name,)))
    again.rebuild()  # the service had stopped before these ended
    assert all(c["outcome"] for d in days for c in store.cards(name, d))


def test_a_confirmed_setup_becomes_a_plan(store):
    plans, now = [], T + dt.timedelta(microseconds=uuid.uuid4().int % 900000)
    svc = Intelligence("NIFTY", store, plans.append, clock=lambda: T)
    s = setup(entry=26010.0, stop=25995.0, at=now)
    svc._found(s)
    assert plans == []  # no live option price yet
    svc.book = book(25990, 26010)
    svc._found(s)
    plan = json.loads(json.dumps(plans[0]))
    assert plan["option"] == "26000 CE" and plan["expiry"] == "2026-12-22" and plan["play"] == 3 and plan["planId"] == s.id
    assert plan["stop"] < plan["entry"]
    card = next(c for c in store.cards("NIFTY", now.date()) if c["id"] == s.id)["card"]
    assert card["targets"]["3"] == pytest.approx(plan["entry"] + 3 * (plan["entry"] - plan["stop"]), abs=0.01)


def test_fii_dii_is_saved(store):
    store.save_fii_dii(dt.date(2026, 12, 15), -1200.5, 900)
    store.save_fii_dii(dt.date(2026, 12, 15), -1300, 950)
    assert store.fii_dii()[dt.date(2026, 12, 15)] == (-1300, 950)
