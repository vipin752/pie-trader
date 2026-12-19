import datetime as dt
import gzip
import io
import json
import random
import tarfile

import pytest

pytest.importorskip("psycopg2")
from live_data import minutes
from pie_trader.auto.candles import Candle
from pie_trader.auto.options import OptionContract, bs_price
from pie_trader.live import past_prices
from pie_trader.live import option_outcomes
from pie_trader.live.execution_cost import charges
from pie_trader.live.option_outcomes import Purchase
from pie_trader.live.pastday import _hindsight, review
from pie_trader.live.context import session
from pie_trader.live.options import OptionCandle

T = dt.datetime(2026, 7, 24, 9, 25)


def chart(*rows, start=T):
    """(open, high, low, close) per minute"""
    return {start + dt.timedelta(minutes=i): Candle(start + dt.timedelta(minutes=i), *r) for i, r in enumerate(rows)}


def follow(chart, at, entry, stop, play, lot, broken):
    return option_outcomes.follow(Purchase("x", "NIFTY", "CE", 25000, dt.date(2026, 7, 28), lot, at, entry, stop), chart, play, broken)


def test_the_owners_example_200_with_a_20_rupee_stop():
    r = follow(chart((200, 205, 198, 204), (204, 221, 203, 220), (220, 241, 219, 240), (240, 261, 239, 260)), T, 200, 180, 3, 65, set())
    assert (r["cost"], r["risk"]) == (39000, 3900)
    assert r["gross"] == 65 * 40 + 130 * 60 and r["hit"]
    assert r["orders"] == 3 and r["charges"] == charges(39000, 39000 + 10400, 3) and r["result"] == round(10400 - r["charges"])
    assert r["r"] == round((10400 - r["charges"]) / 3900, 3), "the first risk is the measure"
    assert [s["price"] for s in r["steps"]] == [200, 220, 240, 260]
    assert "Sell 1 lot," in r["steps"][2]["what"] and "last 2 lots" in r["steps"][3]["what"]


def test_losses_gaps_and_the_end_of_the_day():
    assert follow(chart((200, 201, 179, 190)), T, 200, 180, 3, 65, set())["gross"] == -195 * 20
    gap = follow(chart((200, 201, 199, 200), (170, 175, 165, 168)), T, 200, 180, 3, 65, set())
    assert gap["steps"][-1]["price"] == 170 and gap["gross"] == -195 * 30          # sold where it opened, not at 180
    free = follow(chart((200, 222, 199, 221), (221, 221, 200, 201)), T, 200, 180, 3, 65, set())
    assert free["gross"] == 0 and free["how"] == "BUYING PRICE" and "Stop" in free["steps"][-1]["what"]
    late = follow(chart((200, 210, 199, 208)), T, 200, 180, 3, 65, set())           # no more prices: the last one is used
    assert "End of the day" in late["steps"][-1]["what"] and late["steps"][-1]["price"] == 208


def test_bigger_plays_use_six_lots_and_the_three_minute_trend():
    up = chart((200, 201, 199, 200), (200, 262, 200, 260), (260, 262, 250, 252))
    r = follow(up, T, 200, 180, 6, 65, {T + dt.timedelta(minutes=2)})
    assert r["lots"] == 6 and "trend broke" in r["steps"][-1]["what"] and r["steps"][-1]["price"] == 252
    assert r["gross"] == 195 * 60 + 195 * 52 and r["how"] == "STRUCTURE"


def test_hindsight_never_sells_before_it_buys():
    h = _hindsight(chart((100, 150, 99, 100), (100, 101, 60, 61), (61, 90, 61, 88), (88, 89, 50, 55)))
    assert (h["biggest_rise"]["from"], h["biggest_rise"]["to"]) == (60, 90)


class Memory:
    """Index candles, and option prices worked out from them."""
    def __init__(self, candles, days_left=4, oi=1):
        self.index, self.days_left, self.oi = candles, days_left, oi

    def candles(self, symbol, since=None):
        return [c for c in self.index if since is None or c.ts >= since] if symbol == "NIFTY" else []

    records = ()

    def option_evidence(self, symbol):
        return list(self.records)

    def official_closes(self, _): return {}
    def fii_dii(self):
        return {}

    def fii_positions(self):
        return {}

    def option_day(self, symbol, day):
        out, e = {}, day + dt.timedelta(days=self.days_left)
        today = [c for c in self.index if c.ts.date() == day]
        middle = round(today[0].open / 50) * 50
        for k in range(middle - 500, middle + 501, 50):
            for opt in ("CE", "PE"):
                c = OptionContract(symbol, e, k, opt)
                p = lambda spot, t: bs_price(spot, c, t, 0.13)
                out[c] = {}
                for m in today:
                    o, a, b, x = p(m.open, m.ts), p(m.high, m.ts), p(m.low, m.ts), p(m.close, m.ts)
                    minute = (m.ts - today[0].ts).seconds // 60
                    # Writers follow the trend of that day: puts are written when it rises.
                    up = today[-1].close > today[0].open
                    oi = 100_000 + minute * (900 if (opt == "PE") == up else 100)
                    out[c][m.ts] = OptionCandle(m.ts, o, max(o, a, b, x), min(o, a, b, x), x, oi=oi * self.oi)
        return out


@pytest.fixture(scope="module")
def checked():
    cs = minutes(90, 4)
    days = sorted({c.ts.date() for c in cs})[45:]
    return cs, {d: review(Memory(cs), "NIFTY", d) for d in days}


def test_every_past_trade_follows_the_rules(checked):
    cs, days = checked
    taken = [(d, r, t) for d, r in days.items() for t in r["trades"] if "trade" in t]
    assert len(taken) >= 5
    for d, r, t in taken:
        strike, side = t["option"].split()
        assert side == t["side"] and t["at"][11:16] >= "09:20"
        x = t["trade"]
        assert 0.0599 * x["cost"] - 1 <= x["risk"] <= 0.1001 * x["cost"] + 1 and x["ended"][:10] == d.isoformat() and x["lots"] == 3
        assert [s["at"] for s in x["steps"]] == sorted(s["at"] for s in x["steps"])
    for r in days.values():
        done = [t for t in r["trades"] if "trade" in t]
        assert all(b["at"] >= a["trade"]["ended"] for a, b in zip(done, done[1:]))
        parts = [session(dt.datetime.fromisoformat(t["at"]).time()) for t in done]
        assert None not in parts and len(parts) == len(set(parts))       # one trade per session
        assert all(abs(t["writers"]) > 1 for t in done)
        assert r["result"] == sum(t["trade"]["result"] for t in done)
        assert all("trade" in t or t["reason"] for t in r["trades"])
        json.dumps(r)


def test_on_expiry_day_only_a_1_to_10_trade_with_known_open_interest(checked):
    cs, days = checked
    seen = []
    for d in days:
        for t in review(Memory(cs, days_left=0), "NIFTY", d)["trades"]:
            if "trade" in t:
                seen.append(t)
                assert t["trade"]["play"] == 10 and t["trade"]["lots"] == 10 and 10 in t["plays"]
        assert not any("trade" in t for t in review(Memory(cs, days_left=0, oi=0), "NIFTY", d)["trades"]) or not seen
        if len(seen) >= 2:
            break
    assert seen


def test_a_past_day_never_sees_the_next_one(checked):
    cs, days = checked
    d = next(d for d, r in days.items() if any("trade" in t for t in r["trades"]))
    later = [c if c.ts.date() <= d else Candle(c.ts, c.open + 900, c.high + 900, c.low + 900, c.close + 900) for c in cs]
    assert review(Memory(later), "NIFTY", d) == days[d]


def test_your_own_strike_is_compared_and_missing_prices_are_said(checked):
    cs, days = checked
    d, t = next((d, t) for d, r in days.items() for t in r["trades"] if "trade" in t)
    strike, side = t["option"].split()
    r = review(Memory(cs), "NIFTY", d, float(strike), side)
    mine = next(x for x in r["trades"] if x["at"] == t["at"])
    assert mine["yours"] == mine["trade"] and len(r["strike"]["prices"]) == 375
    assert "error" in review(Memory(cs), "NIFTY", d, 100.0, "CE")["strike"]
    assert "No NIFTY prices" in review(Memory(cs), "NIFTY", dt.date(2020, 1, 1))["error"]
    assert "40 days" in review(Memory(cs), "NIFTY", cs[0].ts.date())["error"]


# ── loading past prices ──
def test_expiry_moves_back_on_a_holiday():
    days = {dt.date(2026, 7, 1) + dt.timedelta(days=k) for k in range(40)} - {dt.date(2026, 7, 14)}
    days = {d for d in days if d.weekday() < 5}
    f = lambda m, d: past_prices.expiry_of(dt.date(2026, m, d), days)
    assert f(7, 24) == dt.date(2026, 7, 28) and f(7, 28) == dt.date(2026, 7, 28) and f(7, 29) == dt.date(2026, 8, 4)
    assert f(7, 8) == f(7, 13) == dt.date(2026, 7, 13)      # Tuesday the 14th is closed
    assert f(8, 7) == dt.date(2026, 8, 11)                   # not traded yet: the usual day
    old = {dt.date(2024, 3, 1) + dt.timedelta(days=k) for k in range(20)}
    assert past_prices.expiry_of(dt.date(2024, 3, 6), old) == dt.date(2024, 3, 7)


def test_a_series_that_follows_the_market_is_split_by_strike():
    at = lambda h, m: int((dt.datetime(2026, 7, 24, h, m) - dt.datetime(1970, 1, 1)).total_seconds()) - 19800
    s = {"timestamp": [at(9, 15), at(9, 16), at(15, 30)], "strike": [23800, 23850, 23850], "open": [100, 80, 1], "high": [110, 85, 1], "low": [95, 78, 1], "close": [105, 82, 1], "oi": [7000, 8000, 1]}
    raw = gzip.compress(json.dumps({"index": "NIFTY", "series": {"ATM_CALL": s, "ATM_PUT": {"timestamp": [1], "strike": []}}}).encode())
    days = {dt.date(2026, 7, 24), dt.date(2026, 7, 28)}
    rows = past_prices.option_candles(raw, days)
    assert [(c.strike, c.opt, c.expiry, k.ts.time(), k.close, k.oi) for c, k in rows] == [
        (23800, "CE", dt.date(2026, 7, 28), dt.time(9, 15), 105, 7000), (23850, "CE", dt.date(2026, 7, 28), dt.time(9, 16), 82, 8000)]

    tar = io.BytesIO()
    with tarfile.open(fileobj=tar, mode="w") as t:
        for name in ("rolling/NIFTY_2026-07-24.json.gz", "rolling/SENSEX_2026-07-24.json.gz"):
            info = tarfile.TarInfo(name)
            info.size = len(raw)
            t.addfile(info, io.BytesIO(raw))
    files = {past_prices.INDEX.format(year=2026, part="2026-07"): b"Epoch,Timestamp,Open,High,Low,Close\n1,2026-07-24T09:15:00,1,2,0.5,1.5\n1,2026-07-24T15:30:00,1,2,0.5,1.5\n",
             past_prices.OPTIONS.format(year=2026): tar.getvalue()}

    class Saved:
        index, options = [], []
        def save_candles(self, symbol, rows): self.index += rows
        def save_option_candles(self, rows): self.options += rows
    store = Saved()
    past_prices.load(store, [2026], files.get)
    assert len(store.index) == 1 and len(store.options) == 2


def test_missed_cards_are_the_expired_ones_that_were_not_traded(checked):
    from pie_trader.live.pastday import missed
    cs, days = checked
    day, taken = next((d, t) for d, r in days.items() for t in r["trades"] if "trade" in t)

    class Day(Memory):
        live = []
        def cards(self, symbol, d): return self.live

    store = Day([c for c in cs if c.ts.date() <= day])
    evening = dt.datetime.combine(day, dt.time(19, 0))
    r = missed(store, "NIFTY", evening)
    card = next(t for t in r["trades"] if t["at"] == taken["at"])
    assert r["day"] == day.isoformat() and "not running" in card["why_missed"] and not card["running"]
    assert card["stop"] < card["entry"] < card["targets"]["3"]
    assert abs(card["targets"]["3"] - card["entry"] - 3 * (card["entry"] - card["stop"])) < 0.05
    # Two minutes after it was found it is still valid, so it is not missed yet.
    found = dt.datetime.fromisoformat(card["at"])
    assert taken["at"] not in [t["at"] for t in missed(store, "NIFTY", found + dt.timedelta(minutes=2))["trades"]]
    # Still open at that moment of the day.
    store.index = [c for c in cs if c.ts < found + dt.timedelta(minutes=7) and c.ts.date() <= day]
    early = [t for t in missed(store, "NIFTY", found + dt.timedelta(minutes=7))["trades"] if t["at"] == card["at"]]
    assert not early or "trade" not in early[0] or early[0]["running"] or early[0]["trade"]["ended"] <= (found + dt.timedelta(minutes=8)).isoformat()
    store.index, store.live = [c for c in cs if c.ts.date() <= day], [{"found_at": card["at"], "card": {"traded": True}}]
    assert card["at"] not in [t["at"] for t in missed(store, "NIFTY", evening)["trades"]]


def test_people_without_a_broker_never_see_anything_younger_than_30_days(checked):
    from pie_trader.live.delayed import LAG, delayed_day
    cs, _ = checked
    last = cs[-1].ts.date()

    class Day(Memory):
        def official_closes(self, _): return {}
        def fii_dii(self): return {last: (9.0, 9.0), last - LAG: (1.0, 1.0), last - LAG - dt.timedelta(days=1): (2.0, 2.0)}
        def news(self): return []
        def open_interest_before(self, *_): return {}

    r = delayed_day(Day(cs), "NIFTY", last)
    newest = last - LAG
    day = dt.date.fromisoformat(r["day"])
    assert dt.timedelta(0) <= newest - day < dt.timedelta(days=5)
    assert r["prices"] and all(p[0][:10] == r["day"] for p in r["prices"])
    assert all(t["at"][:10] == r["day"] for t in r["checked"]["trades"])
    assert all(f["day"] <= r["day"] for f in r["news"]["flows"])
    assert r["chain"]["asOf"][:10] == r["day"] and r["chain"]["reading"]["put_call_ratio"] and len(r["chain"]["rows"]) == 21
    # No open interest was stored on that day, so there is no chain to show.
    assert delayed_day(Day(cs, oi=0), "NIFTY", last)["chain"] is None
    assert "30 days" in delayed_day(Day([c for c in cs if c.ts.date() > newest]), "NIFTY", last)["error"]
