"""The statistics behind a plan, on made-up trades whose answer is known."""
import dataclasses
import datetime as dt

import pytest

from pie_trader.live.evidence import MIN_TRADES, NOT_ENOUGH, advantage, by_week, summary, time_to_target, wilson, with_slippage
from pie_trader.live.option_outcomes import record
from pie_trader.live.selector import select
from test_live import setup
from test_option_outcomes import buy, path
from test_plan_decision import option, past


def ending(records, play, *ends):
    """(how, minutes) of the plan for each trade in turn."""
    for r, (how, minutes) in zip(records, ends):
        r["plans"][str(play)] |= {"how": how, "hit": how == "TARGET", "minutes": minutes}
    return records


def test_reached_in_time_counts_every_trade_also_those_that_never_got_there():
    ends = [("TARGET", 20)] * 4 + [("TARGET", 60)] * 4 + [("TARGET", 200)] * 2 + [("STOP", 5)] * 20 + [("STRUCTURE", 90)] * 5 + [("BUYING PRICE", 30)] * 3 + [("DAY END", 300)] * 2
    t = time_to_target(ending(past(40), 6, *ends), 6, 60)
    assert t["state"] == "READY" and t["trades"] == 40 and t["reached"] == 10 and t["in_time"] == 8 / 40, "200 minutes do not fit into 60"
    assert (t["stop_first"], t["structure_first"], t["buying_price_first"], t["day_end_first"], t["never"]) == (.5, .125, .075, .05, .75)
    assert t["minutes"] == [20, 60, 60] and t["in_time_range"][0] < .2 < t["in_time_range"][1]
    assert time_to_target(ending(past(40), 6, *ends), 6, 10)["in_time"] == 0


def test_time_needs_enough_trades_with_room():
    assert time_to_target(past(MIN_TRADES - 1), 3, 300) == {"state": NOT_ENOUGH, "trades": MIN_TRADES - 1}
    assert time_to_target(past(40, room=(3,)), 10, 300) == {"state": NOT_ENOUGH, "trades": 0}


def test_the_decision_uses_the_minutes_left_and_only_what_had_finished():
    s = setup()
    late = dataclasses.replace(s, found_at=s.found_at.replace(hour=14, minute=40))
    records = ending(past(40), 3, *[("TARGET", 45)] * 40)
    early = select(s, records, option(s)).plans["3"]["time"]
    assert early["in_time"] == 1 and select(late, records, option(late)).plans["3"]["time"]["in_time"] == 0, "30 minutes are left until everything is sold"
    assert select(s, past(40, start=s.found_at + dt.timedelta(days=1)), option(s)).plans["3"]["time"]["state"] == NOT_ENOUGH
    on_expiry = select(s, records, option(s, expiry=dt.timedelta(0))).plans["10"]["time"]
    assert on_expiry["state"] == NOT_ENOUGH, "normal days say nothing about an expiry day"


def test_the_day_ends_every_trade_so_a_late_target_is_never_reached():
    late = dt.datetime(2026, 7, 24, 15, 5)
    r = record(buy(at=late), path(*[200] * 10, 400, start=late), set(), [3, 6, 10])
    assert {p["how"] for p in r["plans"].values()} == {"DAY END"} and not any(p["hit"] for p in r["plans"].values())


def test_trades_of_one_week_are_not_counted_as_separate_proof():
    days = [dt.date(2026, 1, 5) + dt.timedelta(days=i % 5) for i in range(20)] + [dt.date(2026, 2, 2) + dt.timedelta(days=i % 5) for i in range(20)] + \
        [dt.date(2026, 3, 2) + dt.timedelta(days=i % 5) for i in range(20)]
    values = [1.0] * 20 + [1.0] * 20 + [-.6] * 20
    low, high = by_week(days, values)
    assert low < 0 < high and (low, high) == by_week(days, values), "three weeks, one of them bad; and always the same answer"
    assert by_week(days[:20], values[:20]) is None
    records = past(60)
    for r, day, v in zip(records, days, values):
        shift = dt.datetime.combine(day, dt.time(10)) + dt.timedelta(minutes=len(r["setup_id"]))
        r.update(at=shift.isoformat(), expiry=(day + dt.timedelta(days=6)).isoformat())
        r["plans"]["3"]["r"], r["plans"]["6"]["r"] = 0.0, v
    a = advantage(records, 6)
    assert a["average"] > .4 and a["weeks"][0] < 0 and not a["proven"], "sixty trades, but only three weeks"


def test_the_summary_of_known_trades():
    records = past(3, three=0)
    for r, (x, how, gross) in zip(records, [(2.0, "TARGET", 7900), (-1.05, "STOP", -3900), (-.03, "BUYING PRICE", 0)]):
        r["plans"]["3"] |= {"r": x, "gross_r": x + .05, "how": how, "result": gross - 100, "gross": gross, "charges": 100, "hit": how == "TARGET"}
        r |= {"mfe": 1, "mae": -1}
    s = summary(records, 3)
    assert (s["trades"], s["wins"], s["losses"], s["even"]) == (3, 1, 1, 1) and s["median"] == -.03 and s["fall"] == 1.08 and s["net"] == 3700 and s["charges"] == 300
    assert s["target"] == s["stop"] == s["buying_price"] == .333 and s["average"] == round(.92 / 3, 3)
    assert with_slippage(records, 3, 0) == s["average"]
    # 0.5% of 39,000 bought and 39,000 + gross sold, against 3,900 of risk
    assert with_slippage(records[:1], 3, .5) == pytest.approx(2 - .005 * (2 * 39000 + 7900) / 3900, abs=.001)


def test_wilson_stays_inside_the_possible():
    assert wilson(0, 30)[0] == 0 and 0.05 < wilson(0, 30)[1] < .2 and wilson(1, 30)[1] == 1
