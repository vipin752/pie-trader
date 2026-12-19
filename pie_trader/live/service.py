"""Joins the index chart, the option chart, history and storage for one index."""
from __future__ import annotations

import datetime as dt
import logging
import threading
from zoneinfo import ZoneInfo

from ..auto.candles import Candle
from ..auto.options import UNDERLYINGS
from . import history
from .context import Vix, mood, session
from .evidence import chances
from .finder import Finder, Setup
from .option_outcomes import InvalidPurchase, Purchase, usable
from .options import OptionBook
from .plays import Outcome
from .selector import WAIT, select

log = logging.getLogger(__name__)
INDIA = ZoneInfo("Asia/Kolkata")
OPEN, CLOSE = dt.time(9, 15), dt.time(15, 30)
CLOSE_IS_FINAL = dt.time(16, 0)    # the closing auction ends at 15:40
WARM_UP = dt.timedelta(days=120)   # enough weeks for the weekly trend
VIX = "INDIA VIX"
VALID_FOR = dt.timedelta(minutes=5)
WATCH_ONLY = "Watch only. The rules are tested on past NIFTY days; this index first needs its own test."


def now_india() -> dt.datetime:
    return dt.datetime.now(INDIA).replace(tzinfo=None)


def replay(symbol: str, candles: list[Candle], fii_dii: dict | None = None, vix: Vix | None = None,
           fii_positions: dict | None = None, closes: dict | None = None) -> tuple[list[tuple[Setup, dict]], Finder]:
    """Every setup the finder would have taken over these candles, with its outcome."""
    finder, running, finished = Finder(symbol, fii_dii=fii_dii, vix=vix, fii_positions=fii_positions, closes=closes), [], []
    for c in candles:
        new, still = finder.on_candle(c), []
        for o in running:
            result = o.update(c, finder.broken)
            if result:
                finished.append((o.setup, result))
            else:
                still.append(o)
        running = still + [Outcome(s) for s in new]
    return finished, finder


class Intelligence:
    """`send_plan(dict)` hands a trade plan to the Java gateway; `send_break(dict)`
    tells it that a three-minute candle closed beyond the last higher low (calls) or lower high (puts)."""

    def __init__(self, symbol: str, store, send_plan, send_break=lambda message: None, clock=now_india, trades: bool = True):
        """`trades` False: setups of this index are shown and measured, and nothing is ever bought."""
        self.trades = trades
        self.symbol, self.store, self.send_plan, self.send_break, self.clock = symbol, store, send_plan, send_break, clock
        self.traded: tuple[dt.date, float] | None = None   # the future's volume so far today
        self.counted: tuple[dt.datetime, float] | None = None  # … and up to which minute it is in our candles
        self.book = OptionBook()
        self.lock = threading.RLock()
        self.vix: tuple[dt.datetime, float] | None = None
        self.minute: Candle | None = None
        self.running: list[Outcome] = []
        self.traded_in: set = set()   # (day, session) that had a trade
        self.past: dict | None = None  # history.run over every stored day; None while it is being read
        self.evidence: list[dict] = store.option_evidence(symbol)
        self.learning: threading.Thread | None = None
        self.rebuild()

    def rebuild(self) -> None:
        """Start again from the stored candles; used at start and after a backfill."""
        with self.lock:
            fii_dii, vix, held = self.store.fii_dii(), Vix(self.store.candles(VIX)), self.store.fii_positions()
            finished, _ = replay(self.symbol, self.store.candles(self.symbol), fii_dii, vix, held, self.store.official_closes(self.symbol))
            self.store.replace_history(self.symbol, finished)
            self._read_recent()
            self.outcomes = self.store.outcomes(self.symbol)
            # One trade per session, also after a restart.
            for c in self.store.cards(self.symbol, self.clock().date()):
                if (c["card"] or {}).get("traded"):
                    at = dt.datetime.fromisoformat(c["found_at"])
                    self.traded_in.add((at.date(), session(at.time())))
            log.info("%s: %d finished setups in history", self.symbol, len(self.outcomes))

        self.learn()

    def _read_recent(self) -> None:
        """The charts of now, from the stored candles of the last months. Setups in them are not traded: their moment has passed."""
        vix = Vix(self.store.candles(VIX))
        self.finder = Finder(self.symbol, fii_dii=self.store.fii_dii(), vix=vix, fii_positions=self.store.fii_positions(), closes=self.store.official_closes(self.symbol))
        recent = self.store.candles(self.symbol, self.clock() - WARM_UP)
        for c in recent:
            self.finder.on_candle(c)
        self.last = recent[-1].ts if recent else None

    def mend(self, candles: list[Candle]) -> None:
        """Minutes that the live feed missed today, from the broker. Only the charts are read again: that takes seconds, the whole
        history minutes."""
        with self.lock:
            current = self.clock().replace(second=0, microsecond=0)
            self.store.save_candles(self.symbol, [c for c in candles if OPEN <= c.ts.time() < CLOSE and c.ts < current])
            before = self.last
            self._read_recent()
            log.warning("%s: gap in the live prices filled, charts read from %s to %s", self.symbol, before, self.last)

    def on_official_closes(self, closes: dict[dt.date, float]) -> None:
        """A day counts only once its closing price is final."""
        now = self.clock()
        final = {d: c for d, c in closes.items() if c > 0 and (d < now.date() or d == now.date() and now.time() >= CLOSE_IS_FINAL)}
        with self.lock:
            self.store.save_official_closes(self.symbol, final)
            self.finder.flow.closes.update(final)

    def validation(self, first: dt.date, last: dt.date) -> dict:
        """What the paper test compares with: every live decision, the setups that the finished candles show, and what each plan should have made."""
        expected = {r["setup_id"]: r for r in self.evidence}
        seen: dict[str, dict] = {}
        for x in self.store.live_and_replayed(self.symbol, first, last):
            card, row = x["card"] or {}, seen.setdefault(x["id"], {"id": x["id"], "at": x["at"], "side": x["side"], "live": False, "replayed": False})
            if x["source"] == "history":
                row["replayed"] = True
                continue
            row |= {"live": True, "sent": bool(card.get("traded")), "reason": card.get("reason") or None, "option": card.get("option"), "entry": card.get("entry"), "stop": card.get("stop"), "plan": card.get("play")}
            past = expected.get(x["id"])
            if past and card.get("play") and card.get("option") == f"{past['strike']:g} {past['opt']}":
                row |= {"expectedR": past["plans"][str(card["play"])]["r"], "expectedEnd": past["plans"][str(card["play"])]["how"]}
        return {"symbol": self.symbol, "ready": self.past is not None, "setups": list(seen.values())}

    def learn(self) -> None:
        """Reads every stored day again beside the live prices. Until it is done, the evidence of the last start counts."""
        def work():
            try:
                past = history.run(self.store, self.symbol)
                if self.learning is not threading.current_thread():
                    return  # newer prices arrived and are being read
                self.store.replace_option_evidence(self.symbol, past["records"])
                self.past, self.evidence = past, past["records"]
                log.info("%s: %d past option trades are the evidence for the plans", self.symbol, len(self.evidence))
            except Exception:
                log.exception("%s: the past option trades could not be read", self.symbol)
        self.past = None
        self.learning = threading.Thread(target=work, name=f"Learn {self.symbol}", daemon=True)
        self.learning.start()

    def on_flows(self) -> None:
        """New FII and DII figures are in the database."""
        with self.lock:
            self.finder.fii_dii.update(self.store.fii_dii())
            self.finder.fii_positions.update(self.store.fii_positions())

    def on_history(self, candles: list[Candle], last: bool) -> None:
        """Past candles from the broker, in batches; `last` marks the end."""
        with self.lock:
            current = self.clock().replace(second=0, microsecond=0)
            self.store.save_candles(self.symbol, [c for c in candles if OPEN <= c.ts.time() < CLOSE and c.ts < current])
            if last:
                self.rebuild()

    def on_index_price(self, price: float, at: dt.datetime) -> None:
        if price <= 0 or not OPEN <= at.time() < CLOSE:
            return
        with self.lock:
            minute = at.replace(second=0, microsecond=0)
            if self.minute and minute > self.minute.ts:
                self._close_minute()
            if self.minute is None:
                self.minute = Candle(minute, price, price, price, price)
            elif minute == self.minute.ts:
                m = self.minute
                m.high, m.low, m.close = max(m.high, price), min(m.low, price), price

    def tick_clock(self) -> None:
        """Closes the minute on time even if no new price arrives."""
        with self.lock:
            if self.minute and self.clock() >= self.minute.ts + dt.timedelta(minutes=1, seconds=2):
                self._close_minute()

    def on_option_price(self, expiry: dt.date, strike: float, opt: str, ltp: float, bid: float, ask: float, at: dt.datetime, oi: float = 0) -> None:
        with self.lock:
            self.book.on_tick(self.symbol, expiry, strike, opt, ltp, bid, ask, at, oi)

    def on_vix(self, value: float, at: dt.datetime) -> None:
        if value > 0:
            with self.lock:
                self.vix = at, value

    def on_future_volume(self, total_today: float, at: dt.datetime) -> None:
        with self.lock:
            self.traded = at.date(), total_today

    def _volume(self, minute: dt.datetime) -> float:
        """Contracts traded in the minute now closing; 0 when that is not known."""
        if self.traded is None or self.traded[0] != minute.date():
            return 0.0
        before = 0.0 if minute.time() == OPEN else self.counted[1] if self.counted and self.counted[0] == minute else None
        self.counted = minute + dt.timedelta(minutes=1), self.traded[1]
        return 0.0 if before is None else max(0.0, self.traded[1] - before)

    def _close_minute(self) -> None:
        c, self.minute = self.minute, None
        c.volume = self._volume(c.ts)
        if self.vix and self.vix[0] >= c.ts:
            self.finder.vix.add(c.ts, self.vix[1])
            self.store.save_candles(VIX, [Candle(c.ts, *[self.vix[1]] * 4)])
        self.store.save_option_candles(self.book.take_finished(c.ts + dt.timedelta(minutes=1)))
        if self.last and c.ts <= self.last:
            return  # already known from the backfill
        self.store.save_candles(self.symbol, [c])
        self.last = c.ts
        found = self.finder.on_candle(c)
        for side in self.finder.broken:
            self.send_break({"symbol": self.symbol, "side": side, "at": (c.ts + dt.timedelta(minutes=1)).isoformat()})
        for o in list(self.running):
            result = o.update(c, self.finder.broken)
            if result:
                self.running.remove(o)
                self.store.save_setup("live", o.setup, outcome=result)
                self.outcomes.append((o.setup.score, result))
        for s in found:
            self._found(s)

    def _found(self, s: Setup) -> None:
        now = self.clock()
        self.running.append(Outcome(s))
        part = s.found_at.date(), session(s.found_at.time())
        pick, reason = (None, "This session already had its trade.") if part in self.traded_in else self.book.pick(s, now)
        bought = None
        if pick:
            c = pick.contract
            try:
                bought = Purchase(s.id, c.underlying, c.opt, c.strike, c.expiry, UNDERLYINGS[c.underlying].lot, s.found_at, pick.entry, pick.stop)
            except InvalidPurchase as e:
                reason = str(e)
        decision = select(s, self.evidence, bought, reason)
        if decision.selected_plan == WAIT:
            pick, reason = None, decision.reason
        card = {"probability": chances(usable(self.evidence, s.found_at)[0], decision.expiry_day), "plays": s.plays, "traded": False, "reason": reason,
                "valid_until": (s.found_at + VALID_FOR).isoformat(), "selector": decision.shown()}
        if pick:
            play = decision.selected_plan
            risk = pick.entry - pick.stop
            card |= {"traded": self.trades, "reason": "" if self.trades else WATCH_ONLY, "option": f"{pick.contract.strike:g} {pick.contract.opt}", "expiry": pick.contract.expiry.isoformat(),
                     "entry": pick.entry, "stop": pick.stop, "play": play, "expiry_day": pick.expiry_day, "option_detail": pick.detail,
                     "targets": {str(n): round(pick.entry + n * risk, 2) for n in s.plays}}
        self.store.save_setup("live", s, card=card)
        log.info("%s setup %s score %d: %s", self.symbol, s.side, s.score, reason or f"1:{card['play']} plan sent")
        if pick and self.trades:
            self.traded_in.add(part)
            self.send_plan({"planId": s.id, "symbol": self.symbol, "option": card["option"], "expiry": card["expiry"],
                            "entry": pick.entry, "stop": pick.stop, "play": play, "score": s.score,
                            "validUntil": card["valid_until"]})

    def cards(self) -> dict:
        now = self.clock()
        today = now.date()
        with self.lock:
            vix = self.finder.vix.at(now)
            view = {**self.finder.plan.view(), "session": session(now.time()), "vix": vix, "mood": mood(vix)}
            return {"view": view, "symbol": self.symbol, "history": len(self.outcomes), "last_candle": self.last.isoformat() if self.last else None,
                    "cards": self.store.cards(self.symbol, today), "past": self.store.last_setups(self.symbol), "not_taken": dict(self.finder.why_not.most_common(8))}
