"""Postgres storage for the intelligence system."""
from __future__ import annotations

import datetime as dt
import json
import threading
from pathlib import Path

import psycopg2
from psycopg2.extras import execute_values

from ..auto.candles import Candle
from ..auto.options import OptionContract
from .options import OptionCandle

SCHEMA = Path(__file__).with_name("schema.sql")


def connect(url: str):
    conn = psycopg2.connect(url, options="-c search_path=intelligence")
    conn.autocommit = True
    return conn


def create_tables(url: str) -> None:
    conn = connect(url)
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_lock(7431)")  # two services starting together
            cur.execute(SCHEMA.read_text(encoding="utf-8"))
    finally:
        conn.close()


class Store:
    """One connection, shared by the service's threads. Reopened if it drops."""

    def __init__(self, url: str):
        self._url, self._conn, self._lock = url, None, threading.Lock()
        create_tables(url)

    def _run(self, work):
        with self._lock:
            for attempt in (1, 2):
                if self._conn is None or self._conn.closed:
                    self._conn = connect(self._url)
                try:
                    with self._conn.cursor() as cur:
                        return work(cur)
                except (psycopg2.OperationalError, psycopg2.InterfaceError):
                    self._conn.close()
                    if attempt == 2:
                        raise

    def save_candles(self, symbol: str, candles: list[Candle]) -> None:
        rows = {c.ts: (symbol, c.ts, c.open, c.high, c.low, c.close, c.volume) for c in candles}
        if rows:
            self._run(lambda cur: execute_values(cur, """
                INSERT INTO candles VALUES %s ON CONFLICT (symbol, ts) DO UPDATE SET open = EXCLUDED.open,
                high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close,
                volume = CASE WHEN EXCLUDED.volume > 0 THEN EXCLUDED.volume ELSE candles.volume END""",
                list(rows.values()), page_size=2000))

    def candles(self, symbol: str, since: dt.datetime | None = None) -> list[Candle]:
        def work(cur):
            cur.execute("SELECT ts, open, high, low, close, volume FROM candles WHERE symbol = %s AND ts >= %s ORDER BY ts",
                        (symbol, since or dt.datetime(2000, 1, 1)))
            return [Candle(*r) for r in cur.fetchall()]
        return self._run(work)

    def save_official_closes(self, symbol: str, closes: dict[dt.date, float]) -> None:
        if closes:
            self._run(lambda cur: execute_values(cur, """INSERT INTO official_close VALUES %s
                ON CONFLICT (symbol, day) DO UPDATE SET close = EXCLUDED.close""", [(symbol, d, c) for d, c in closes.items()]))

    def official_closes(self, symbol: str) -> dict[dt.date, float]:
        return self._run(lambda cur: cur.execute("SELECT day, close FROM official_close WHERE symbol = %s", (symbol,)) or dict(cur.fetchall()))

    def live_and_replayed(self, symbol: str, first: dt.date, last: dt.date) -> list[dict]:
        """Every setup of these days, as it was found live and as the broker's finished candles show it."""
        def work(cur):
            cur.execute("""SELECT id::text, source, side, found_at, card FROM setups WHERE symbol = %s AND found_at >= %s AND found_at < %s
                           ORDER BY found_at, source""", (symbol, first, last + dt.timedelta(days=1)))
            return [{"id": i, "source": s, "side": side, "at": at.isoformat(), "card": card} for i, s, side, at, card in cur.fetchall()]
        return self._run(work)

    def save_option_candles(self, rows: list[tuple]) -> None:
        """(contract, candle) pairs."""
        if rows:
            values = [(o.underlying, o.expiry, o.strike, o.opt, c.ts, c.open, c.high, c.low, c.close, c.oi) for o, c in rows]
            self._run(lambda cur: execute_values(cur, """
                INSERT INTO option_candles (symbol, expiry, strike, opt, ts, open, high, low, close, oi) VALUES %s
                ON CONFLICT (symbol, expiry, strike, opt, ts) DO UPDATE SET oi = EXCLUDED.oi
                WHERE option_candles.oi = 0 AND EXCLUDED.oi > 0""", values, page_size=2000))

    def option_day(self, symbol: str, day: dt.date) -> dict[OptionContract, dict[dt.datetime, Candle]]:
        """Every strike stored for one day: contract → minute → candle."""
        def work(cur):
            cur.execute("""SELECT expiry, strike, opt, ts, open, high, low, close, oi FROM option_candles
                           WHERE symbol = %s AND ts >= %s AND ts < %s""", (symbol, day, day + dt.timedelta(days=1)))
            out: dict = {}
            for expiry, strike, opt, *c, oi in cur.fetchall():
                out.setdefault(OptionContract(symbol, expiry, strike, opt), {})[c[0]] = OptionCandle(*c, oi=oi)
            return out
        return self._run(work)

    def open_interest_before(self, symbol: str, expiry: dt.date, day: dt.date) -> dict[tuple[float, str], float]:
        """(strike, CE or PE) → open interest at the end of the last stored day before this one."""
        def work(cur):
            cur.execute("SELECT max(ts)::date FROM option_candles WHERE symbol = %s AND expiry = %s AND ts < %s AND ts >= %s",
                        (symbol, expiry, day, day - dt.timedelta(days=7)))
            last = cur.fetchone()[0]
            if last is None:
                return {}
            cur.execute("""SELECT DISTINCT ON (strike, opt) strike, opt, oi FROM option_candles
                           WHERE symbol = %s AND expiry = %s AND ts >= %s AND ts < %s AND oi > 0 ORDER BY strike, opt, ts DESC""",
                        (symbol, expiry, last, last + dt.timedelta(days=1)))
            return {(float(k), opt): float(oi) for k, opt, oi in cur.fetchall()}
        return self._run(work)

    def save_setup(self, source: str, setup, card: dict | None = None, outcome: dict | None = None) -> None:
        self._run(lambda cur: cur.execute("""
            INSERT INTO setups (id, source, symbol, side, found_at, score, detail, card, outcome)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (source, id) DO UPDATE SET
            card = COALESCE(EXCLUDED.card, setups.card), outcome = COALESCE(EXCLUDED.outcome, setups.outcome)""",
            (setup.id, source, setup.symbol, setup.side, setup.found_at, setup.score, json.dumps(setup.detail()),
             json.dumps(card) if card else None, json.dumps(outcome) if outcome else None)))

    def replace_history(self, symbol: str, finished: list[tuple]) -> None:
        """A replay always covers all stored candles, so its result replaces the last one."""
        rows = [(s.id, "history", s.symbol, s.side, s.found_at, s.score, json.dumps(s.detail()), None, json.dumps(o))
                for s, o in finished]

        def work(cur):
            cur.execute("BEGIN")
            try:
                cur.execute("DELETE FROM setups WHERE source = 'history' AND symbol = %s", (symbol,))
                if rows:
                    execute_values(cur, "INSERT INTO setups VALUES %s", rows)
                # A setup that was still running when the service stopped gets its ending here.
                cur.execute("""UPDATE setups live SET outcome = past.outcome FROM setups past WHERE live.source = 'live'
                    AND past.source = 'history' AND live.id = past.id AND live.symbol = %s AND live.outcome IS NULL""", (symbol,))
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise
        self._run(work)

    def outcomes(self, symbol: str) -> list[tuple[int, dict]]:
        """(score, outcome) of every finished setup. One seen both live and in a replay counts once."""
        def work(cur):
            cur.execute("""SELECT DISTINCT ON (id) score, outcome FROM setups
                           WHERE symbol = %s AND outcome IS NOT NULL ORDER BY id, source DESC""", (symbol,))
            return cur.fetchall()
        return self._run(work)

    def replace_option_evidence(self, symbol: str, records: list[dict]) -> None:
        rows = [(r["setup_id"], symbol, r["expiry"], r["strike"], r["opt"], r["lot"], r["at"], json.dumps(r)) for r in records]

        def work(cur):
            cur.execute("BEGIN")
            try:
                cur.execute("DELETE FROM option_outcomes WHERE symbol = %s", (symbol,))
                if rows:
                    execute_values(cur, "INSERT INTO option_outcomes VALUES %s", rows)
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise
        self._run(work)

    def option_evidence(self, symbol: str) -> list[dict]:
        """option_outcomes.record of every bought option, oldest first."""
        def work(cur):
            cur.execute("SELECT data FROM option_outcomes WHERE symbol = %s ORDER BY bought_at", (symbol,))
            return [r[0] for r in cur.fetchall()]
        return self._run(work)

    def cards(self, symbol: str, day: dt.date) -> list[dict]:
        def work(cur):
            cur.execute("""SELECT id::text, side, found_at, score, detail, card, outcome FROM setups
                           WHERE source = 'live' AND symbol = %s AND found_at >= %s AND found_at < %s ORDER BY found_at DESC""",
                        (symbol, day, day + dt.timedelta(days=1)))
            names = [d[0] for d in cur.description]
            return [{**dict(zip(names, r)), "found_at": r[2].isoformat()} for r in cur.fetchall()]
        return self._run(work)

    def cards_between(self, first: dt.date, last: dt.date) -> tuple[dt.date | None, list[dict]]:
        """The day of the oldest live card there is, and every live card of these days, newest first. Cards are never deleted.
        `broken_at`: the index went through the setup's stop before the card's time was over."""
        def work(cur):
            cur.execute("SELECT min(found_at)::date FROM setups WHERE source = 'live'")
            oldest = cur.fetchone()[0]
            cur.execute("""SELECT id::text, symbol, side, found_at, score, detail, card, outcome,
                             (SELECT min(c.ts) FROM candles c WHERE c.symbol = s.symbol AND c.ts >= s.found_at AND c.ts < left(s.card->>'valid_until', 19)::timestamp
                              AND CASE WHEN s.side = 'CE' THEN c.low <= (s.detail->>'stop')::float ELSE c.high >= (s.detail->>'stop')::float END)
                           FROM setups s WHERE source = 'live' AND found_at >= %s AND found_at < %s ORDER BY found_at DESC""", (first, last + dt.timedelta(days=1)))
            names = ("id", "symbol", "side", "found_at", "score", "detail", "card", "outcome", "broken_at")
            return oldest, [{**dict(zip(names, r)), "found_at": r[3].isoformat(), "broken_at": r[8] and r[8].isoformat()} for r in cur.fetchall()]
        return self._run(work)

    def card(self, card_id: str) -> dict | None:
        def work(cur):
            cur.execute("SELECT id::text, symbol, side, found_at, score, detail, card, outcome FROM setups WHERE id = %s ORDER BY source DESC LIMIT 1", (card_id,))
            r = cur.fetchone()
            return r and {**dict(zip(("id", "symbol", "side", "found_at", "score", "detail", "card", "outcome"), r)), "found_at": r[3].isoformat()}
        return self._run(work)

    def save_zones(self, symbol: str, frame: str, zones: list, version: int, seen: dt.datetime) -> None:
        """As they stand now. A zone that is over keeps its last state."""
        rows = {(z.kind, z.up, z.created): (symbol, frame, z.kind, z.up, z.created, z.top, z.bottom, z.known, z.state, z.touches, z.first_touch, z.ended, version, json.dumps(z.shown(frame)), seen) for z in zones}
        if rows:
            self._run(lambda cur: execute_values(cur, """INSERT INTO zones VALUES %s ON CONFLICT (symbol, frame, kind, up, created) DO UPDATE SET top = EXCLUDED.top, bottom = EXCLUDED.bottom,
                state = EXCLUDED.state, touches = EXCLUDED.touches, first_touch = EXCLUDED.first_touch, ended = EXCLUDED.ended, version = EXCLUDED.version, data = EXCLUDED.data, seen = EXCLUDED.seen""", list(rows.values())))

    def zone_counts(self, symbol: str) -> list[dict]:
        """What became of the stored zones, by chart and kind."""
        def work(cur):
            cur.execute("""SELECT frame, kind, count(*), count(*) FILTER (WHERE first_touch IS NOT NULL OR state IN ('TURNED','RECLAIMED','ENDED')),
                           count(*) FILTER (WHERE state IN ('TURNED','RECLAIMED','ENDED')) FROM zones WHERE symbol = %s GROUP BY 1, 2 ORDER BY 1, 2""", (symbol,))
            return [dict(zip(("frame", "kind", "zones", "reached", "broken"), r)) for r in cur.fetchall()]
        return self._run(work)

    def last_setups(self, symbol: str, limit: int = 6) -> list[dict]:
        """The newest setups found in the past candles, with how each play ended."""
        def work(cur):
            cur.execute("""SELECT id::text, side, found_at, score, detail->'entry', detail->'stop', detail->'plays', outcome FROM setups
                           WHERE source = 'history' AND symbol = %s ORDER BY found_at DESC LIMIT %s""", (symbol, limit))
            names = ("id", "side", "found_at", "score", "entry", "stop", "plays", "outcome")
            return [{**dict(zip(names, r)), "found_at": r[2].isoformat()} for r in cur.fetchall()]
        return self._run(work)

    def save_fii_dii(self, day: dt.date, fii_cr: float, dii_cr: float) -> None:
        self._run(lambda cur: cur.execute("""INSERT INTO fii_dii VALUES (%s, %s, %s)
            ON CONFLICT (day) DO UPDATE SET fii_cr = EXCLUDED.fii_cr, dii_cr = EXCLUDED.dii_cr""", (day, fii_cr, dii_cr)))

    def save_fii_positions(self, days: dict[dt.date, float]) -> None:
        if days:
            self._run(lambda cur: execute_values(cur, """INSERT INTO fii_positions VALUES %s
                ON CONFLICT (day) DO UPDATE SET long_pct = EXCLUDED.long_pct""", list(days.items())))

    def fii_positions(self) -> dict[dt.date, float]:
        return self._run(lambda cur: cur.execute("SELECT day, long_pct FROM fii_positions") or dict(cur.fetchall()))

    def save_news(self, headlines: list) -> None:
        if headlines:
            rows = {h.url: (h.url, h.source, h.title, h.published_at, h.about) for h in headlines}
            self._run(lambda cur: execute_values(cur, "INSERT INTO news VALUES %s ON CONFLICT (url) DO UPDATE SET title = EXCLUDED.title", list(rows.values())))

    def news(self, limit: int = 40) -> list[dict]:
        def work(cur):
            cur.execute("SELECT url, source, title, published_at, about FROM news ORDER BY published_at DESC LIMIT %s", (limit,))
            return [{"url": u, "source": s, "title": t, "published_at": p.isoformat(), "about": a} for u, s, t, p, a in cur.fetchall()]
        return self._run(work)

    def fii_dii(self) -> dict[dt.date, tuple[float, float]]:
        def work(cur):
            cur.execute("SELECT day, fii_cr, dii_cr FROM fii_dii")
            return {d: (f, i) for d, f, i in cur.fetchall()}
        return self._run(work)
