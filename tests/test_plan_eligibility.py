"""Room, expiry day and money for a plan are worked out in one place."""
import datetime as dt

import pytest

from pie_trader.live.limits import with_limits
from pie_trader.live.plan_eligibility import eligibility
from pie_trader.live.selector import select
from test_live import T, setup
from test_plan_decision import option


@pytest.mark.parametrize("far,plans", [(140.0, [3]), (159.9, [3]), (160.0, [3, 6]), (199.9, [3, 6]), (200.0, [3, 6, 10])])
def test_room_is_the_same_for_the_setup_and_the_decision(far, plans):
    s = setup(far=far)                              # entry 100, stop 90
    can = eligibility(s, False, option(s))
    assert s.plays == plans == [n for n, e in can.items() if e.eligible]
    for n, e in can.items():
        assert (e.required, e.available, e.level) == (n * 10, round(far - 100, 2), "Last week high") and bool(e.reason) is not e.eligible
        assert select(s, [], option(s)).plans[str(n)]["eligibility"] == e.shown()


def test_expiry_day_money_and_time():
    s = setup()
    e = eligibility(s, True, option(s))
    assert [n for n in e if e[n].eligible] == [10] and "only 1:10" in e[3].reason and e[10].needs == 200_000
    n = eligibility(s, False, option(s))
    assert (n[3].needs, n[6].needs, n[10].needs) == (0, 200_000, 300_000) and (n[3].cost, n[10].cost) == (39_000, 130_000)
    assert eligibility(s, False)[3].cost is None
    late = setup(at=T.replace(hour=15, minute=10))
    assert not any(x.eligible for x in eligibility(late, False).values())


def line(day, hour, gross, plan=3, expiry_day=False, entry=200.0, stop=180.0):
    lots, at = {3: 3, 10: 10}[plan], dt.datetime(2026, 7, day, hour, 0)
    return {"at": at.isoformat(), "ended": (at + dt.timedelta(minutes=5)).isoformat(), "plan": plan, "lots": lots, "units": lots * 65, "entry": entry, "stop": stop,
            "gross": gross, "r": gross / 3900, "exits": 1, "expiry_day": expiry_day}


def test_the_limits_leave_out_what_the_risk_engine_would():
    loss = [line(6, 10, -3900), line(6, 12, -3900), line(6, 14, 7800), line(7, 10, 7800)]
    small = with_limits(loss, 100_000)                     # 5,000 a day and a week, three lots
    assert small["taken"] == 1 and small["refused"] == {"daily loss limit": 2, "weekly loss limit": 1} and small["lots"] == 3
    big = with_limits(loss, 200_000)                       # 10,000; six lots, so 7,800 lost at once
    assert big["taken"] == 1 and big["net"] < -7800
    assert with_limits([line(6, 10, -3900), line(13, 10, 7800)], 100_000)["taken"] == 2, "a new week starts again"
    same_hour = [line(6, 10, -390, stop=198), line(6, 10, 0, stop=198)]
    assert with_limits(same_hour, 200_000)["refused"] == {"waiting after a loss": 1}
    assert with_limits([line(7, 10, 0, plan=10, expiry_day=True, entry=60, stop=55)], 100_000)["refused"] == {"more money needed for this plan": 1}
    assert with_limits([line(7, 10, 0, plan=10, expiry_day=True, entry=60, stop=55)], 200_000)["taken"] == 1
    edge = [line(6, 10, -2400, stop=189), line(6, 12, -2400, stop=187)]         # the second may lose 2,535 of the 2,600 left, but charges took about 170
    assert with_limits(edge, 100_000)["refused"] == {"daily loss limit": 1}
    flat = [line(6, 10, 0, stop=198), line(6, 12, 0, stop=198), line(6, 14, 0, stop=198)]
    assert with_limits(flat, 200_000)["taken"] == 3, "only charges lost: no loss in a row"
    assert with_limits([], 200_000)["net"] == 0
