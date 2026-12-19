import datetime as dt

import chart_intelligence
from angel_feed.token_mapper import TokenMapper
from chart_intelligence import INDIA, ChartIntelligence
from kafka_utils.tick_processor import TickProcessor

NOW = dt.datetime(2026, 12, 16, 10, 0, 5)


class Engine:
    def __init__(self):
        self.calls = []

    def __getattr__(self, name):
        return lambda *args: self.calls.append((name, args))


def service(monkeypatch):
    monkeypatch.setattr(chart_intelligence, "now_india", lambda: NOW)
    s, e = ChartIntelligence(""), Engine()
    s._engines = {"NIFTY": e}
    return s, e


def tick(**kw):
    at = kw.pop("at", NOW)
    return TickProcessor().process({"token": "1", "symbol": "NIFTY", "strike": 26000, "optionType": "CE", "expiry": "2026-12-22", "ltp": 150,
                                    "bid": 149.9, "ask": 150.1, "oi": 5200, "timestamp": int(at.replace(tzinfo=INDIA).timestamp() * 1000)} | kw)


def test_prices_reach_the_right_chart(monkeypatch):
    s, e = service(monkeypatch)
    s.on_tick(tick())
    s.on_tick(tick(optionType="SPOT", expiry=None, ltp=26010))
    s.on_tick(tick(optionType="FUT", volume=4200000))
    s.on_tick(tick(optionType="SPOT", symbol="INDIA VIX", ltp=14.5))
    s.on_tick(tick(symbol="BANKNIFTY"))
    s.on_tick(tick(at=NOW - dt.timedelta(minutes=2)))
    assert e.calls == [("on_option_price", (dt.date(2026, 12, 22), 26000, "CE", 150.0, 149.9, 150.1, NOW, 5200)), ("on_index_price", (26010.0, NOW)),
                       ("on_future_volume", (4200000, NOW)), ("on_vix", (14.5, NOW))]


def test_history_is_read_as_indian_time(monkeypatch):
    s, e = service(monkeypatch)
    s.on_history({"symbol": "NIFTY", "candles": [["2026-12-15T09:15:00+05:30", 1, 2, 0.5, 1.5, 0]], "last": True})
    s.on_history({"symbol": "OTHER", "candles": [], "last": True})
    (name, (candles, last)), = e.calls
    e.store = Engine()
    s.on_history({"symbol": "INDIA VIX", "candles": [["2026-12-15T09:15:00+05:30", 14, 15, 13, 14.5, 0]], "last": False})
    assert e.store.calls[0][0] == "save_candles" and e.store.calls[0][1][0] == "INDIA VIX" and len(e.calls) == 1
    assert name == "on_history" and last and candles[0].ts == dt.datetime(2026, 12, 15, 9, 15) and candles[0].high == 2


def test_the_nearest_expiry_is_by_date():
    m = TokenMapper()
    for token, expiry in (("a", "2099-02-01"), ("b", "2098-12-30"), ("c", "2020-01-01")):
        m.learn(tick(token=token, expiry=expiry))
    assert m.get_nearest_expiry("nifty") == "2098-12-30" and m.get_info("a")["strike"] == 26000


def test_a_past_day_is_checked_only_when_it_is_past(monkeypatch):
    s, e = service(monkeypatch)
    e.store, e.symbol = "store", "NIFTY"
    monkeypatch.setattr(chart_intelligence, "review", lambda *a: {"asked": a})
    yesterday = NOW.date() - dt.timedelta(days=1)
    assert s.past_day("nifty", yesterday, 26000, "CE") == {"asked": ("store", "NIFTY", yesterday, 26000, "CE")}
    assert "error" in s.past_day("NIFTY", NOW.date(), None, None)
    assert s.past_day("SENSEX", yesterday, None, None) is None


def test_past_results_wait_until_they_are_read(monkeypatch):
    s, e = service(monkeypatch)
    e.past, e.symbol = None, "NIFTY"
    assert s.performance("NIFTY") is None and s.performance("OTHER") is None
    e.past = {"lines": [], "days": []}
    assert s.performance("nifty")["trades"] == []
