"""Trade history, replay, and the owner's PAT script."""
import datetime as dt
import json

import pytest

from pie_trader.auto.candles import Candle
from pie_trader.live import history
from pie_trader.live.execution_cost import charges
from pie_trader.live.pastday import review
from pie_trader.live.pat import Pat
from test_live import minutes
from test_pastday import Memory


@pytest.fixture(scope="module")
def past():
    cs = minutes(90, 4)
    first = sorted({c.ts.date() for c in cs})[45]
    run = history.run(Memory(cs), "NIFTY")
    return cs, first, {**history.trades(run, "NIFTY", first), "records": run["records"]}


def stored(cs, h):
    store = Memory(cs)
    store.records = h["records"]
    return store


def test_the_list_says_the_same_as_the_past_day_page(past):
    cs, first, h = past
    taken = [t for t in h["trades"] if t["result"] != "REJECTED"]
    assert h["sum"]["taken"] == len(taken) >= 5 and h["sum"]["rejected"] == len(h["trades"]) - len(taken)
    assert h["sum"]["wins"] + h["sum"]["losses"] + h["sum"]["even"] == len(taken)
    assert [t["at"] for t in h["trades"]] == sorted((t["at"] for t in h["trades"]), reverse=True)
    day = dt.date.fromisoformat(taken[0]["at"][:10])
    same = {t["at"]: t for t in review(Memory(cs), "NIFTY", day)["trades"]}
    for t in h["trades"]:
        if t["at"][:10] == day.isoformat():
            there = same[t["at"]]
            assert t["option"] == there.get("option") and t["reason"] == there.get("reason")
            if t["result"] != "REJECTED":
                assert t["net"] == there["trade"]["result"] and abs(t["net"] - (t["gross"] - t["charges"])) <= 1
                assert t["mae"] <= 0 <= t["mfe"] and list(t["minutes_to"].values()) == sorted(t["minutes_to"].values())
        else:
            assert t["result"] != "REJECTED" or t["reason"]
    json.dumps(h)


def test_without_option_prices_nothing_is_made_up(past):
    cs, first, _ = past

    class Bare(Memory):
        def option_day(self, symbol, day):
            return {}
    h = history.trades(history.run(Bare(cs), "NIFTY"), "NIFTY", first)
    assert h["days_with_prices"] == 0 and h["trades"] and all(t["result"] == "REJECTED" and not t["prices"] and t["selector"] == "WAIT" for t in h["trades"])
    r = history.replay(Bare(cs), "NIFTY", dt.datetime.fromisoformat(h["trades"][0]["at"]))
    assert r["option"] is None and r["steps"] == [] and "No option prices" in r["missing"]


def test_a_replay_decides_with_nothing_that_came_later(past):
    cs, _, h = past
    t = next(t for t in h["trades"] if t["result"] != "REJECTED")
    at = dt.datetime.fromisoformat(t["at"])
    r = history.replay(stored(cs, h), "NIFTY", at)
    assert r["card"] == t and len(r["index"]) == 375 and len(r["option"]) == 375
    assert r["steps"][0]["at"] == t["at"] and r["steps"][0]["price"] == t["entry"]
    assert all(e["known"] > e["at"] for e in r["events"] + r["pat"]["marks"])
    assert all(z["since"] < t["at"] for z in r["zones"] + r["pat"]["blocks"])
    other = [c if c.ts < at else Candle(c.ts, c.open + 700, c.high + 700, c.low + 700, c.close + 700) for c in cs]
    changed = history.replay(Memory(other), "NIFTY", at)
    for part in ("decision", "zones", "levels", "structure", "targets", "plan"):
        if part == "decision":      # what the writers did comes from option prices, which this test also works out from the index
            assert {k: v for k, v in changed[part].items() if k not in ("writers", "pcr", "selector", "tried")} == {k: v for k, v in r[part].items() if k not in ("writers", "pcr", "selector", "tried")}
        else:
            assert changed[part] == r[part], part
    assert changed["pat"]["blocks"] == r["pat"]["blocks"]
    assert history.replay(Memory(cs), "NIFTY", at.replace(hour=15, minute=29)) == {"error": "No setup was found at that minute."}
    json.dumps(r)


def test_charges_are_the_same_as_in_java():
    assert charges(39_000, 46_800, 3) == pytest.approx(178.24, abs=0.01)     # JournalServiceTest.an_example_by_hand


# ── PAT ──
def walk(*prices):
    """One five-minute candle for each price, one point high and low around it."""
    start, out, before = dt.datetime(2026, 12, 1, 9, 15), [], prices[0]
    for i, p in enumerate(prices):
        out.append(Candle(start + dt.timedelta(minutes=5 * i), before, max(before, p) + 1, min(before, p) - 1, p))
        before = p
    return out


def leg(a, b, n):
    return [a + (b - a) * i / n for i in range(1, n + 1)]


def test_pat_breaks_turns_and_leaves_an_order_block():
    up = [100] + leg(100, 130, 12) + leg(130, 112, 12) + leg(112, 150, 12) + leg(150, 135, 12)
    pat, marks = Pat(), []
    for c in walk(*up, *leg(135, 170, 12)):
        marks += pat.update(c)
    assert [m.side for m in marks if m.kind != "SWEEP"][-1] == "CE" and pat.way == "CE" and marks[-1].level == 151
    block = pat.shown("CE")[-1]
    assert block.edge == 134 and block.near == pytest.approx(134 + block.near - block.edge) and block.near > block.edge
    for c in walk(*up, *leg(135, 170, 12), *leg(170, 125, 12))[-12:]:
        marks += pat.update(c)
    assert block not in pat.blocks["CE"], "a close below its far end ends the block"
    assert pat.way == "PE" and [m.kind for m in marks if m.side == "PE"][-1] == "CHOCH"


def test_pat_calls_it_a_sweep_only_when_price_closes_back():
    hill = leg(100, 131, 31) + leg(131, 100, 31)
    for last, swept in ((125, True), (140, False)):
        pat = Pat()
        for i, c in enumerate(walk(100, *hill)):
            c.high += i == 31                              # the top is one candle
            pat.update(c)
        assert [p for p, _ in pat.pools["PE"]] == [133]
        marks = pat.update(Candle(dt.datetime(2026, 12, 2, 9, 15), 120, 141, 119, last))
        assert ([m.level for m in marks if m.kind == "SWEEP"] == [133]) is swept and pat.pools["PE"] == []
