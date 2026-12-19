import datetime as dt

import pytest

pytest.importorskip("psycopg2")
from live_data import minutes
from pie_trader.auto.candles import Candle
from pie_trader.auto.options import OptionContract
from pie_trader.live.liquidity import _what_happened, read_map, two_charts
from pie_trader.live.options import OptionCandle
from pie_trader.live.outlook import outlook

T = dt.datetime(2026, 12, 16, 9, 15)


def bar(i, high, low, close):
    return Candle(T + dt.timedelta(minutes=5 * i), close, high, low, close)


def test_a_level_is_open_swept_testing_or_broken():
    assert _what_happened(110, True, [bar(0, 109, 100, 105)]) == {"state": "OPEN"}
    swept = _what_happened(110, True, [bar(0, 109, 100, 105), bar(1, 112, 104, 111), bar(2, 112, 104, 108)])
    assert swept["state"] == "SWEPT" and swept["candles"] == 1 and swept["at"][11:16] == "09:20"
    assert _what_happened(110, True, [bar(i, 115, 111, 113) for i in range(12)])["state"] == "BROKEN"
    assert _what_happened(110, True, [bar(i, 115, 111, 113) for i in range(3)])["state"] == "TESTING"
    assert _what_happened(100, False, [bar(0, 105, 99, 101)])["state"] == "SWEPT"


def test_the_map_is_made_of_what_was_known():
    cs = minutes(60, 4)
    day = sorted({c.ts.date() for c in cs})[50]
    cut = dt.datetime.combine(day, dt.time(11, 2))
    m = read_map("NIFTY", [c for c in cs if c.ts < cut], day)
    earlier = [c for c in cs if c.ts.date() < day]
    last = [c for c in earlier if c.ts.date() == earlier[-1].ts.date()]
    by = {x["name"]: x for x in m["levels"]}
    assert by["Previous day high"]["price"] == round(max(c.high for c in last), 2)
    assert by["Previous day close"]["price"] == round(last[-1].close, 2)
    assert {"Previous week high", "Previous month low", "Opening range high", "First session low"} <= set(by)
    assert "Second session high" not in by and "Third session high" not in by
    assert all(e["at"] < cut.isoformat() and e["at"][:10] == day.isoformat() for e in m["events"])
    assert all(p > m["price"] for p in m["targets"]["CE"]) and all(p < m["price"] for p in m["targets"]["PE"])
    assert {z["kind"] for z in m["zones"]} <= {"Order block", "Mitigation block", "Breaker block", "Fair value gap", "Inverse fair value gap"}
    r = m["range"]
    assert r is None or r["low"] < r["ote_calls"][0] < r["ote_calls"][1] < r["middle"] < r["ote_puts"][0] < r["high"]


class Memory:
    def __init__(self, cs, options):
        self.cs, self.options = cs, options

    def candles(self, symbol, since=None):
        return [c for c in self.cs if c.ts >= since]

    def official_closes(self, _):
        return {}

    def option_day(self, symbol, day):
        return self.options


def test_both_charts_must_be_there_fresh_and_of_one_contract():
    cs = minutes(60, 4)
    day = cs[-1].ts.date()
    today = [c for c in cs if c.ts.date() == day]
    now = today[59].ts + dt.timedelta(minutes=1, seconds=5)
    strike = round(today[59].close / 50) * 50
    contract = OptionContract("NIFTY", day + dt.timedelta(days=3), strike, "CE")
    prices = {c.ts: OptionCandle(c.ts, 100, 101, 99, 100) for c in today}
    states = lambda r: [c["state"] for c in r["checks"]]
    live = two_charts(Memory(cs, {contract: prices}), "NIFTY", now, contract)
    assert live["both"] and states(live) == ["LIVE", "LIVE", "PASS", "PASS"]
    assert live["index"][-1][0] < now.isoformat() and live["option"]["name"] == f"{strike} CE" and len(live["option"]["candles"]) == 12
    old = {t: c for t, c in prices.items() if t < now - dt.timedelta(minutes=10)}
    assert states(two_charts(Memory(cs, {contract: old}), "NIFTY", now, contract)) == ["LIVE", "STALE", "FAIL", "PASS"]
    none = two_charts(Memory(cs, {}), "NIFTY", now)
    assert not none["both"] and none["option"] is None and none["checks"][1]["state"] == "MISSING"
    ended = OptionContract("NIFTY", day - dt.timedelta(days=1), strike, "CE")
    assert not two_charts(Memory(cs, {ended: prices}), "NIFTY", now, ended)["both"]
    evening = dt.datetime.combine(day, dt.time(20, 0))
    assert states(two_charts(Memory(cs, {contract: prices}), "NIFTY", evening, contract))[0] == "HISTORICAL"
    card = two_charts(Memory(cs, {contract: prices}), "NIFTY", evening, contract, until=today[30].ts)
    assert card["index"][-1][0] < today[30].ts.isoformat() and card["option"]["candles"][-1][0] < today[30].ts.isoformat()
    assert "error" in two_charts(Memory([], {}), "NIFTY", now)


def test_the_outlook_names_the_close_and_is_measured_for_nifty_only():
    day = lambda d, rows: [Candle(dt.datetime(2026, 12, d, 15, 25 + i), *r) for i, r in enumerate(rows)]
    up = day(17, [(100, 101, 99, 100)]) + day(18, [(100, 110, 100, 109)])
    o = outlook("NIFTY", up)
    assert (o["kind"], o["change_pct"], o["finished"]) == ("UP_STRONG", 9.0, True) and o["measured"]["opens_higher"] == 67
    assert outlook("BANKNIFTY", up)["measured"] is None
    assert outlook("NIFTY", day(17, [(100, 101, 99, 100)]) + day(18, [(100, 110, 90, 91)]))["kind"] == "DOWN_WEAK"
    assert outlook("NIFTY", day(17, [(100, 101, 99, 100)])) is None
