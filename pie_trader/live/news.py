"""Headlines, and FII and DII figures, from public sources into the database.

Headlines are shown and kept, but they do not change a trade or its score yet:
there is no history to test that on. FII and DII only change the score.
"""
from __future__ import annotations

import csv
import datetime as dt
import email.utils
import html
import io
import logging
import re
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from zoneinfo import ZoneInfo

from .finder import long_share

log = logging.getLogger(__name__)
INDIA = ZoneInfo("Asia/Kolkata")
MAX_BYTES = 3_000_000
FEEDS = {
    "Economic Times": "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
    "Mint": "https://www.livemint.com/rss/markets",
    "Mint economy": "https://www.livemint.com/rss/economy",
}
# Free for personal, non-commercial use only. Provisional NSE figures, added after each session.
FLOWS = "https://raw.githubusercontent.com/aswinv90/indian-market-historical-data/main/data/FLOWS/"
# The big stocks of NIFTY, and what moves the whole market.
ABOUT = {
    "HDFCBANK": r"hdfc bank", "ICICIBANK": r"icici bank", "RELIANCE": r"reliance (industries|retail|jio)|\bril\b|\bjio\b|reliance(?! (power|infra))",
    "BHARTIARTL": r"bharti airtel|\bairtel\b", "LT": r"larsen|\bl&t\b", "SBIN": r"\bsbi\b(?! (life|card))|state bank of india", "INFY": r"infosys",
    "RBI": r"\brbi\b|repo rate|monetary policy", "FED": r"\bfed\b|federal reserve|powell", "FII": r"\bfiis?\b|\bfpis?\b|foreign (portfolio )?investors?",
    "OIL": r"\bcrude\b|\bbrent\b|\bopec", "RUPEE": r"\brupee\b", "TARIFF": r"tariff|trade deal|trump", "BUDGET": r"union budget|\bgst\b", "WAR": r"\bwar\b|missile|ceasefire",
}


@dataclass
class Headline:
    url: str
    source: str
    title: str
    published_at: dt.datetime   # IST
    about: list[str]


def download(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (PIE Trader; personal use)"})
    with urllib.request.urlopen(request, timeout=20) as r:
        return r.read(MAX_BYTES)


def about(title: str) -> list[str]:
    return [name for name, words in ABOUT.items() if re.search(words, title, re.I)]


def headlines(source: str, raw: bytes) -> list[Headline]:
    """The items of one RSS feed. One without a date, a title or a web address is left out."""
    if b"<!ENTITY" in raw[:5000]:
        raise ValueError("the feed defines its own entities")  # never needed, and a known way to exhaust memory
    out = []
    for item in ET.fromstring(raw).iter("item"):
        text = lambda tag: html.unescape(re.sub(r"<[^>]+>", "", item.findtext(tag) or "")).strip()
        title, url = " ".join(text("title").split())[:300], text("link")
        try:
            when = email.utils.parsedate_to_datetime(text("pubDate"))
        except (TypeError, ValueError):
            try:
                when = dt.datetime.fromisoformat(text("pubDate"))
            except ValueError:
                continue
        if title and url.startswith("https://"):
            when = when.astimezone(INDIA).replace(tzinfo=None) if when.tzinfo else when
            out.append(Headline(url.split("?")[0], source, title, when, about(title)))
    return out


def load_news(store, get=download) -> int:
    found = 0
    for source, url in FEEDS.items():
        try:
            items = headlines(source.split()[0] if source.startswith("Mint") else source, get(url))
            store.save_news(items)
            found += len(items)
        except Exception as e:
            log.warning("⚠️ No headlines from %s: %s", source, e)
    return found


def load_flows(store, get=download) -> bool:
    """FII and DII cash figures and FII index futures. True if anything was read."""
    done = False
    try:
        rows = list(csv.DictReader(io.StringIO(get(FLOWS + "fii_dii_cash.csv").decode())))
        known = store.fii_dii()
        for r in rows:
            day, figures = dt.date.fromisoformat(r["Date"]), (float(r["FII_Net_Cr"]), float(r["DII_Net_Cr"]))
            if known.get(day) != figures:
                store.save_fii_dii(day, *figures)
        done = bool(rows)
    except Exception as e:
        log.warning("⚠️ No FII and DII cash figures: %s", e)
    try:
        rows = csv.DictReader(io.StringIO(get(FLOWS + "fii_derivatives.csv").decode()))
        shares = {dt.date.fromisoformat(r["Date"]): float(r["FII_Long_Ratio_Pct"]) for r in rows if r["FII_Long_Ratio_Pct"]}
        store.save_fii_positions({d: s for d, s in shares.items() if 0 <= s <= 100})
        done = done or bool(shares)
    except Exception as e:
        log.warning("⚠️ No FII futures figures: %s", e)
    return done


def overview(store, today: dt.date) -> dict:
    """FII and DII of the last five days up to `today`, and the latest headlines."""
    cash, held = ({d: v for d, v in known.items() if d <= today} for known in (store.fii_dii(), store.fii_positions()))
    usual = lambda d: long_share(held, d + dt.timedelta(days=1))[1]
    return {"headlines": store.news(),
            "flows": [{"day": d.isoformat(), "fii_cr": cash[d][0], "dii_cr": cash[d][1]} for d in sorted(cash, reverse=True)[:5]],
            "positions": [{"day": d.isoformat(), "long_pct": held[d], "usual_pct": usual(d) and round(usual(d), 1)} for d in sorted(held, reverse=True)[:5]]}
