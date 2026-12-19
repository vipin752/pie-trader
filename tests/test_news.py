import datetime as dt

import pytest

pytest.importorskip("psycopg2")
from pie_trader.live import news
from pie_trader.live.finder import Finder, long_share

D = dt.date(2026, 12, 16)
FEED = b"""<?xml version="1.0"?><rss><channel><title>x</title>
<item><title><![CDATA[Reliance Industries &amp; HDFC Bank lift Nifty <b>today</b>]]></title><link>https://a.in/1?utm=rss</link><pubDate>Wed, 16 Dec 2026 04:00:00 GMT</pubDate></item>
<item><title>Some firm wins an order</title><link>https://a.in/2</link><pubDate>2026-12-16T10:00:00+05:30</pubDate></item>
<item><title>No date</title><link>https://a.in/3</link></item>
<item><title>Bad link</title><link>javascript:alert(1)</link><pubDate>Wed, 16 Dec 2026 04:00:00 GMT</pubDate></item>
</channel></rss>"""


def test_headlines_are_read_as_plain_text_in_indian_time():
    first, second = news.headlines("Mint", FEED)
    assert first.title == "Reliance Industries & HDFC Bank lift Nifty today" and first.url == "https://a.in/1"
    assert first.published_at == dt.datetime(2026, 12, 16, 9, 30) and set(first.about) == {"RELIANCE", "HDFCBANK"}
    assert second.published_at == dt.datetime(2026, 12, 16, 10, 0) and second.about == []
    with pytest.raises(ValueError):
        news.headlines("x", b'<!DOCTYPE a [<!ENTITY b "c">]><rss/>')


@pytest.mark.parametrize("title,expected", [
    ("RBI keeps repo rate unchanged", ["RBI"]), ("FIIs sell again as rupee falls", ["FII", "RUPEE"]), ("SBI Life results", []), ("SBI raises rates", ["SBIN"]),
    ("Reliance Power jumps 5%", []), ("Trump tariff fears hit L&T", ["LT", "TARIFF"]), ("Federal employees return", []), ("Oil India gains", [])])
def test_what_a_headline_is_about(title, expected):
    assert news.about(title) == expected


class Store:
    def __init__(self): self.cash, self.held, self.saved = {}, {}, []
    def save_news(self, rows): self.saved += rows
    def news(self): return []
    def official_closes(self, _): return {}
    def fii_dii(self): return dict(self.cash)
    def save_fii_dii(self, day, f, d): self.cash[day] = (f, d)
    def fii_positions(self): return dict(self.held)
    def save_fii_positions(self, days): self.held |= days


def test_one_broken_source_does_not_stop_the_others():
    store, feeds = Store(), iter([FEED, b"<html>blocked", FEED])
    assert news.load_news(store, lambda url: next(feeds)) == 4
    flows = {"fii_dii_cash.csv": b"Date,FII_Net_Cr,DII_Net_Cr\n2026-12-15,1068.2,-2475.9\n2026-12-16,1984.4,-426.4\n"}
    assert news.load_flows(store, lambda url: flows[url.split("/")[-1]])      # the futures file is missing
    assert store.cash[D] == (1984.4, -426.4) and store.held == {}
    flows["fii_derivatives.csv"] = b"Date,FII_Long_Ratio_Pct\n2026-12-15,25.9\n2026-12-16,\n2026-12-14,900\n"
    news.load_flows(store, lambda url: flows[url.split("/")[-1]])
    assert store.held == {dt.date(2026, 12, 15): 25.9}
    assert news.overview(store, D)["flows"][0] == {"day": "2026-12-16", "fii_cr": 1984.4, "dii_cr": -426.4}
    assert not news.load_flows(store, lambda url: 1 / 0)


def test_fii_futures_are_compared_with_their_usual_share_and_never_look_ahead():
    held = {D - dt.timedelta(days=k): 20.0 for k in range(1, 22)}
    held[D - dt.timedelta(days=1)] = 30.0
    held[D] = 1.0                                             # published after today's close
    f = Finder("N", fii_positions=held)
    assert long_share(held, D) == (30.0, 20.0)
    assert f._positions("CE", D) is True and f._positions("PE", D) is False
    assert f._positions("CE", D + dt.timedelta(days=9)) is None             # too old
    assert Finder("N", fii_positions={D - dt.timedelta(days=1): 30.0})._positions("CE", D) is None
