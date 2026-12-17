"""Loads past NIFTY prices into the database, for the past-day check:

    python -m pie_trader.live.past_prices 2026 2025

One-minute NIFTY candles and one-minute candles of 21 strikes around the market,
from two public collections on GitHub. Neither is checked against the exchange,
and neither may be shown to clients without a data licence.
Safe to run again: prices already stored stay, and missing open interest is added.
"""
from __future__ import annotations

import csv
import datetime as dt
import gzip
import io
import json
import os
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

from ..auto.candles import Candle
from ..auto.options import OptionContract
from .options import OptionCandle
from .store import Store

INDEX = "https://raw.githubusercontent.com/technovusin/nifty50-historical-data/main/1min/{year}/NIFTY50_1min_{part}.csv"
OPTIONS = "https://github.com/Ved-Aghera-15/dhan-nifty-sensex-options-1min/releases/download/data-v1/dhan_rolling_{year}.tar"
OPEN, CLOSE = dt.time(9, 15), dt.time(15, 30)
TUESDAY_FROM = dt.date(2025, 8, 28)   # NIFTY weekly options expired on Thursdays before


def index_candles(text: str) -> list[Candle]:
    rows = csv.DictReader(io.StringIO(text))
    out = [Candle(dt.datetime.fromisoformat(r["Timestamp"]), *(float(r[k]) for k in ("Open", "High", "Low", "Close"))) for r in rows]
    return [c for c in out if OPEN <= c.ts.time() < CLOSE]


def expiry_of(day: dt.date, trading_days: set[dt.date]) -> dt.date:
    """The weekly expiry on or after this day; the day before when that is a holiday."""
    def nominal(d):
        return d + dt.timedelta(days=((1 if d > TUESDAY_FROM else 3) - d.weekday()) % 7)
    e = nominal(day)
    while e not in trading_days and min(trading_days) < e <= max(trading_days):
        e -= dt.timedelta(days=1)
        if e < day:  # this week's was moved to before this day
            return expiry_of(nominal(day) + dt.timedelta(days=1), trading_days)
    return e


def option_candles(raw: bytes, trading_days: set[dt.date]) -> list[tuple[OptionContract, Candle]]:
    """One file of the collection. Its series follow the market, so one series holds many strikes."""
    data, out = json.loads(gzip.decompress(raw)), {}
    for name, s in data["series"].items():
        opt, times = "CE" if name.endswith("_CALL") else "PE", s.get("timestamp") or []
        if any(len(s.get(k) or []) != len(times) for k in ("strike", "open", "high", "low", "close")):
            continue
        oi = s.get("oi") or []
        oi = oi if len(oi) == len(times) else [0] * len(times)
        for i, at in enumerate(times):
            ts = dt.datetime(1970, 1, 1) + dt.timedelta(seconds=at + 19800)
            if OPEN <= ts.time() < CLOSE and s["low"][i] > 0 and ts.date() in trading_days:
                c = OptionContract(data["index"], expiry_of(ts.date(), trading_days), float(s["strike"][i]), opt)
                out[c, ts] = OptionCandle(ts, s["open"][i], s["high"][i], s["low"][i], s["close"][i], oi=oi[i] or 0)
    return [(c, candle) for (c, _), candle in out.items()]


def download(url: str) -> bytes | None:
    try:
        with urllib.request.urlopen(url, timeout=120) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def load(store: Store, years: list[int], get=download) -> None:
    wanted = set()
    for year in sorted({y for year in years for y in (year - 1, year)}):     # the year before gives the direction in January
        parts = [f"{year}", *(f"{year}-{m:02d}" for m in range(1, 13))]
        for part in parts:
            text = get(INDEX.format(year=year, part=part))
            if text:
                candles = index_candles(text.decode())
                store.save_candles("NIFTY", candles)
                wanted |= {c.ts.date() for c in candles}
                print(f"NIFTY {part}: {len(candles)} minutes")
                if part == parts[0]:
                    break
    for year in years:
        raw = get(OPTIONS.format(year=year))
        if raw is None:
            print(f"No option prices for {year}")
            continue
        with tempfile.TemporaryFile() as f:
            f.write(raw)
            f.seek(0)
            del raw
            with tarfile.open(fileobj=f) as tar:
                done = 0
                for item in tar:
                    if item.isfile() and Path(item.name).name.startswith("NIFTY_"):
                        store.save_option_candles(option_candles(tar.extractfile(item).read(), wanted))
                        done += 1
                        if done % 20 == 0:
                            print(f"Options {year}: {Path(item.name).name[6:16]}", flush=True)
        print(f"Options {year}: done")


if __name__ == "__main__":
    url = os.getenv("POSTGRES_URL", "")
    if not url or not sys.argv[1:] or not all(a.isdigit() for a in sys.argv[1:]):
        sys.exit("Set POSTGRES_URL, then: python -m pie_trader.live.past_prices 2026 [2025 ...]")
    load(Store(url), [int(a) for a in sys.argv[1:]])
