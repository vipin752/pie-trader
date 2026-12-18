"""Plans are measured on the option that was bought, and on nothing else."""
import datetime as dt

import pytest

from pie_trader.auto.candles import Candle
from pie_trader.live.execution_cost import charges
from pie_trader.live.option_outcomes import InvalidPurchase, Purchase, excursion, follow, record, usable
from pie_trader.live.plays import LOTS, PLAYS

T = dt.datetime(2026, 7, 24, 9, 25)
END = dt.date(2026, 7, 28)


def buy(opt="CE", lot=65, **changes):
    return Purchase(**{"setup_id": "a", "underlying": "NIFTY", "opt": opt, "strike": 25000, "expiry": END, "lot": lot, "at": T, "entry": 200, "stop": 180} | changes)


def path(*prices, start=T):
    """One candle a minute from price to price; the rest of the day stays at the last one."""
    out, before = {}, prices[0]
    for i in range(400):
        p = prices[i] if i < len(prices) else prices[-1]
        t = start + dt.timedelta(minutes=i)
        if t.time() >= dt.time(15, 30):
            break
        out[t] = Candle(t, before, max(before, p), min(before, p), p)
        before = p
    return out


def sold(r):
    return [(s["price"], int(s["what"].split("Sell ")[1].replace("the last ", "").replace("all ", "").split()[0])) for s in r["steps"][1:] if "Sell" in s["what"]]


@pytest.mark.parametrize("play,sales", [
    (3, [(240, 1), (260, 2)]), (6, [(260, 3), (300, 2), (320, 1)]), (10, [(260, 3), (300, 5), (360, 1), (400, 1)])])
def test_every_plan_sells_exactly_its_lots(play, sales):
    r = follow(buy(), path(200, *range(202, 420, 2)), play, set())
    assert sold(r) == sales and sum(n for _, n in sales) == LOTS[play] == r["lots"] and r["how"] == "TARGET"
    assert r["orders"] == 1 + len(sales) and r["gross"] == sum((p - 200) * n * 65 for p, n in sales)
    assert r["charges"] == charges(200 * LOTS[play] * 65, sum(p * n * 65 for p, n in sales), 1 + len(sales)), "each order once, on what was really paid and received"
    assert r["r"] == round((r["gross"] - r["charges"]) / (20 * LOTS[play] * 65), 3) and r["spread"] is None


@pytest.mark.parametrize("play", PLAYS)
def test_from_one_to_one_the_stop_is_the_buying_price(play):
    r = follow(buy(), path(200, 219, 190, 220, 200), play, set())
    assert r["how"] == "BUYING PRICE" and r["gross"] == 0 and r["r"] < 0, "only the charges are lost"
    assert follow(buy(), path(200, 219, 180), play, set())["how"] == "STOP"


@pytest.mark.parametrize("play,early,late", [(6, 250, 262), (10, 262, 302)])
def test_the_three_minute_trail_counts_only_after_half_is_sold(play, early, late):
    broken = {T + dt.timedelta(minutes=2)}
    assert follow(buy(), path(200, early, early, 230), play, broken)["how"] != "STRUCTURE"
    r = follow(buy(), path(200, late, late, 230), play, broken)
    assert r["how"] == "STRUCTURE" and sum(n for _, n in sold(r)) == LOTS[play]
    assert follow(buy(), path(200, 241, 241, 230), 3, broken)["how"] != "STRUCTURE", "1:3 never follows the chart"


def test_a_purchase_needs_a_real_contract():
    for wrong in ({"underlying": "NIFTY 50"}, {"opt": "SPOT"}, {"opt": ""}, {"lot": 50}, {"lot": 0}, {"strike": 0}, {"expiry": dt.date(2026, 7, 23)},
                  {"stop": 200}, {"stop": 0}, {"entry": float("nan")}):
        with pytest.raises(InvalidPurchase):
            buy(**wrong)
    assert buy("PE").identity() == {"setup_id": "a", "underlying": "NIFTY", "opt": "PE", "strike": 25000, "expiry": "2026-07-28", "lot": 65,
                                    "at": "2026-07-24T09:25:00", "entry": 200, "stop": 180, "risk": 20}


def test_a_missing_price_is_said_and_never_filled_in():
    chart = path(200, 201, 202, 203, 265)
    assert "no price at 09:25" in follow(buy(), {t: c for t, c in chart.items() if t != T}, 3, set())["error"]
    holes = {t: c for t, c in chart.items() if t != T + dt.timedelta(minutes=2)}
    r = record(buy(), holes, set(), [3])
    assert r["missing"] == 1 and usable([r]) == ([], {"later": 0, "missing prices": 1, "no valid option": 0, "twice": 0})
    none = record(buy(), {}, set(), [3])
    assert none["error"] and none["plans"] == {} and usable([none])[1]["missing prices"] == 1


def test_only_finished_valid_and_different_purchases_are_evidence():
    r = record(buy(), path(200, *range(202, 420, 2)), set(), [3, 6, 10], expiry_day=False)
    other = record(buy(setup_id="b", at=T), path(200, 180), set(), [3])
    assert r["known"] == max(p["ended"] for p in r["plans"].values())
    known = dt.datetime.fromisoformat(r["known"])
    assert usable([r, other], known)[0] == [r, other] and usable([r, other], known - dt.timedelta(minutes=1)) == ([other], {"later": 1, "missing prices": 0, "no valid option": 0, "twice": 0})
    assert usable([r, dict(r)])[1]["twice"] == 1
    index = {**r, "opt": None, "strike": None}
    assert usable([index, {"3": {"r": 2}}, {**r, "lot": 1}]) == ([], {"later": 0, "missing prices": 0, "no valid option": 3, "twice": 0}), "NIFTY results have no contract"


def test_how_far_it_went_ends_with_the_first_stop():
    x = excursion(buy(), path(200, 241, 230, 180, 400))
    assert (x["mfe"], x["mae"], x["minutes_to"]) == (2.05, -1.0, {"1": 1, "2": 1})
