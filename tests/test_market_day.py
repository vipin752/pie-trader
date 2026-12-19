"""The exchange's closing price, minutes that the feed missed, and the facts for the paper test."""
import datetime as dt
import os
import uuid

import pytest

from live_data import minutes
from pie_trader.auto.candles import Candle
from pie_trader.live.context import Flow
from pie_trader.live.finder import Finder
from pie_trader.live.liquidity import read_map
from pie_trader.live.outlook import outlook
from pie_trader.live.service import Intelligence
from pie_trader.live.store import Store
from test_live import Memory, setup

WED, THU, FRI = (dt.datetime(2026, 12, d, 9, 15) for d in (16, 17, 18))


def day(at, o, h, l, c):
    return [Candle(at, o, o, o, o), Candle(at + dt.timedelta(minutes=1), o, h, l, c)]


def test_the_auction_close_decides_which_way_a_day_closed():
    cs = day(WED, 100, 110, 90, 105) + day(THU, 105, 112, 100, 111) + day(FRI, 111, 112, 110, 111)
    plain, real = Flow(), Flow({THU.date(): 104.0})
    for c in cs:
        plain.update(c), real.update(c)
    assert plain.bias["day"] == "CE" and real.bias["day"] == "PE", "above yesterday's high at 15:29, back inside at the official close"
    later = {}
    f = Flow(later)
    for c in cs[:4]:
        f.update(c)
    later[THU.date()] = 104.0      # arrives in the evening, before the next day begins
    for c in cs[4:]:
        f.update(c)
    assert f.bias["day"] == "PE"


def test_the_page_names_the_official_close_and_says_when_it_is_not_known():
    cs = day(THU, 100, 101, 99, 100) + day(FRI, 100, 110, 90, 108)
    assert outlook("NIFTY", cs)["kind"] == "UP_STRONG" and outlook("NIFTY", cs)["official"] is False
    o = outlook("NIFTY", cs, {FRI.date(): 95.0})
    assert (o["close"], o["official"], o["kind"]) == (95.0, True, "DOWN_WEAK")
    many = minutes(3, 2)
    last = many[-1].ts.date()
    before = max(c.ts.date() for c in many if c.ts.date() < last)
    level = next(x for x in read_map("N", many, last, {before: 12345.0})["levels"] if x["name"] == "Previous day close")
    assert level["price"] == 12345.0


class Kept(Memory):
    """Remembers, and counts how often the whole history is read."""
    def __init__(self, candles=()):
        super().__init__()
        self.by_minute, self.closes, self.whole = {c.ts: c for c in candles}, {}, 0
    def save_candles(self, name, cs):
        if name == "NIFTY":
            self.by_minute |= {c.ts: c for c in cs}
    def candles(self, name, since=None): return [c for t, c in sorted(self.by_minute.items()) if since is None or t >= since] if name == "NIFTY" else []
    def replace_history(self, *_): self.whole += 1
    def save_official_closes(self, _, closes): self.closes |= closes
    def official_closes(self, _): return dict(self.closes)


def test_a_gap_is_filled_from_the_broker_without_a_late_trade_and_without_reading_years():
    cs = minutes(3, 6)
    cut = next(i for i, c in enumerate(cs) if c.ts.date() == cs[-1].ts.date()) + 60
    now, sent, store = [cs[cut].ts], [], Kept(cs[:cut])
    svc = Intelligence("NIFTY", store, sent.append, clock=lambda: now[0])
    now[0] = cs[cut + 90].ts + dt.timedelta(seconds=20)
    svc.mend(cs[cut - 5:cut + 91])
    whole = Finder("NIFTY")
    for c in cs[:cut + 90]:
        whole.on_candle(c)
    assert svc.last == cs[cut + 89].ts, "the minute that is still running is left to the feed"
    assert svc.finder.plan.view() == whole.plan.view(), "as if nothing had been missed"
    assert sent == [] and store.whole == 1, "setups of the gap are over, and the history was read at the start only"


def test_todays_close_counts_only_after_the_auction():
    now, store = [FRI.replace(hour=15, minute=50)], Kept()
    svc = Intelligence("NIFTY", store, lambda p: None, clock=lambda: now[0])
    svc.on_official_closes({THU.date(): 25_900.0, FRI.date(): 25_808.1, WED.date(): 0})
    assert store.closes == {THU.date(): 25_900.0}
    now[0] = FRI.replace(hour=16, minute=5)
    svc.on_official_closes({FRI.date(): 25_728.55})
    assert store.closes[FRI.date()] == 25_728.55 and svc.finder.flow.closes[FRI.date()] == 25_728.55


@pytest.mark.skipif(not os.getenv("PIE_TEST_DB_URL"), reason="needs a Postgres database")
def test_the_paper_test_sees_live_and_replayed_setups_side_by_side():
    store, name = Store(os.environ["PIE_TEST_DB_URL"]), "TEST" + uuid.uuid4().hex[:8].upper()
    store.save_official_closes(name, {FRI.date(): 1.5})
    store.save_official_closes(name, {FRI.date(): 2.5})
    assert store.official_closes(name) == {FRI.date(): 2.5}
    both, missed, only_live = (setup(at=FRI + dt.timedelta(minutes=m)) for m in (30, 60, 90))
    for s in (both, missed, only_live):
        s.symbol = name
    store.replace_history(name, [(both, {}), (missed, {})])
    store.save_setup("live", both, card={"traded": True, "option": "25000 CE", "entry": 200.0, "stop": 180.0, "play": 3, "reason": ""})
    store.save_setup("live", only_live, card={"traded": False, "reason": "Option writers are not moving our way."})

    svc = Intelligence.__new__(Intelligence)
    svc.store, svc.symbol, svc.past = store, name, {}
    svc.evidence = [{"setup_id": both.id, "strike": 25000.0, "opt": "CE", "plans": {"3": {"r": 1.9, "how": "TARGET"}}}]
    v = svc.validation(FRI.date(), FRI.date())
    rows = {x["id"]: x for x in v["setups"]}
    assert v["ready"] and (rows[both.id]["live"], rows[both.id]["replayed"], rows[both.id]["expectedR"], rows[both.id]["sent"]) == (True, True, 1.9, True)
    assert (rows[missed.id]["live"], rows[missed.id]["replayed"]) == (False, True)
    assert (rows[only_live.id]["replayed"], rows[only_live.id]["reason"]) == (False, "Option writers are not moving our way.")
    assert svc.validation(THU.date(), THU.date())["setups"] == []
