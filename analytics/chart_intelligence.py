"""Runs the chart engine (pie_trader.live) inside this service.

Prices and past candles come from the Java gateway over Kafka; trade plans go
back the same way. The option engine in option_intelligence/ is background
information and never opens a trade.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import threading
import time

from kafka_utils.kafka_producer import KafkaProducerService
from kafka_utils.topics import TRADE_PLANS_TOPIC, TRADE_STRUCTURE_TOPIC
from pie_trader.auto.candles import Candle
from pie_trader.auto.options import OptionContract
from pie_trader.live.chain import read_chain
from pie_trader.live.options import OptionCandle
from pie_trader.live.delayed import delayed_day
from pie_trader.live.news import load_flows, load_news, overview
from pie_trader.live.liquidity import read_map, two_charts
from pie_trader.live.outlook import outlook
from pie_trader.live import history, performance, tiers, zones
from pie_trader.live.pastday import missed, review
from pie_trader.live.service import INDIA, VIX, Intelligence, now_india
from pie_trader.live.store import Store

logger = logging.getLogger(__name__)
INDICES = [s.strip().upper() for s in os.getenv("PIE_INDICES", "NIFTY,BANKNIFTY,FINNIFTY,MIDCPNIFTY,SENSEX").split(",") if s.strip()]
TRADED = {"NIFTY"}  # the others are shown; each needs its own past-day proof and the owner's yes first


class ChartIntelligence:
    def __init__(self, postgres_url: str):
        self._url = postgres_url
        self._engines: dict[str, Intelligence] = {}
        self._producer = None
        self._missed: dict[str, tuple[float, dict]] = {}
        self._missed_lock = threading.Lock()
        self._delayed: dict[str, tuple[float, dict]] = {}
        self._reader: Store | None = None            # its own line to the database: long reads must not hold up the live prices
        self._views: dict[tuple, tuple[float, dict | None]] = {}
        self._plans: dict[str, dict] = {}
        self._views_lock = threading.Lock()

    def start(self) -> None:
        threading.Thread(target=self._run, name="ChartIntelligence", daemon=True).start()

    def _run(self) -> None:
        while not self._engines:
            try:
                store = Store(self._url)
                self._engines = {s: Intelligence(s, store, self._send_plan, self._send_break, trades=s in TRADED) for s in INDICES}
                logger.info("✅ Chart engine ready for %s", ", ".join(INDICES))
            except Exception as e:
                logger.error("❌ Chart engine is waiting for the database: %s", e)
                time.sleep(10)
        while True:
            time.sleep(1)
            for engine in self._engines.values():
                try:
                    engine.tick_clock()
                except Exception:
                    logger.exception("❌ Chart engine, %s", engine.symbol)

    def _send_plan(self, plan: dict) -> None:
        self._send(TRADE_PLANS_TOPIC, plan)

    def _send_break(self, message: dict) -> None:
        self._send(TRADE_STRUCTURE_TOPIC, message)

    def _send(self, topic: str, message: dict) -> None:
        if self._producer is None:
            self._producer = KafkaProducerService()
        self._producer.send(topic, message, key=message["symbol"])
        self._producer.flush()

    def on_tick(self, tick: dict) -> None:
        symbol = tick["symbol"].upper()
        engine = self._engines.get(symbol)
        if engine is None and symbol != VIX:
            return
        now = now_india()
        at = dt.datetime.fromtimestamp(tick["timestamp"] / 1000, INDIA).replace(tzinfo=None)
        if abs(now - at) > dt.timedelta(seconds=60):
            return  # a price from before the market opened, or a wrong clock
        if symbol == VIX:
            for engine in self._engines.values():
                engine.on_vix(tick["ltp"], at)
        elif tick["optionType"] == "SPOT":
            engine.on_index_price(tick["ltp"], at)
        elif tick["optionType"] == "FUT":
            engine.on_future_volume(tick["volume"], at)
        elif tick.get("expiry"):
            engine.on_option_price(dt.date.fromisoformat(tick["expiry"]), tick["strike"], tick["optionType"],
                                   tick["ltp"], tick["bid"], tick["ask"], at, tick["oi"])

    def on_history(self, message: dict) -> None:
        """{"symbol", "candles": [[time, open, high, low, close, volume]], "last"}"""
        symbol = message["symbol"]
        if symbol not in INDICES and symbol != VIX:
            return
        while not self._engines:
            time.sleep(1)  # messages keep their order, so wait for the database here
        if message.get("closes"):
            if symbol in self._engines:
                self._engines[symbol].on_official_closes({dt.date.fromisoformat(d[:10]): c for d, c in message["closes"]})
            return
        candles = [Candle(dt.datetime.fromisoformat(t).replace(tzinfo=None), o, h, l, c, v) for t, o, h, l, c, v in message["candles"]]
        if message.get("option"):
            o = message["option"]
            contract = OptionContract(symbol, dt.date.fromisoformat(o["expiry"]), o["strike"], o["type"])
            self._engines[symbol].store.save_option_candles([(contract, OptionCandle(c.ts, c.open, c.high, c.low, c.close)) for c in candles])
        elif symbol == VIX:  # sent before the indices, so their replay already has it
            next(iter(self._engines.values())).store.save_candles(VIX, candles)
        elif message.get("mend"):
            self._engines[symbol].mend(candles)
        else:
            self._engines[symbol].on_history(candles, message["last"])

    def start_news(self) -> None:
        """Headlines every ten minutes, FII and DII every hour. A source that fails is tried again."""
        def work():
            asked = 0.0
            while True:
                if self._engines:
                    engines = list(self._engines.values())
                    load_news(engines[0].store)
                    if time.time() - asked >= 3600:
                        asked = time.time()
                        if load_flows(engines[0].store):
                            for engine in engines:
                                engine.on_flows()
                time.sleep(600 if self._engines else 5)
        threading.Thread(target=work, name="News", daemon=True).start()

    def news(self) -> dict | None:
        if not self._engines:
            return None
        return overview(next(iter(self._engines.values())).store, now_india().date())

    def past_day(self, symbol: str, day: dt.date, strike: float | None, opt: str | None) -> dict | None:
        engine = self._engines.get(symbol.upper())
        if engine is None:
            return None
        if day >= now_india().date():
            return {"error": "Choose a day before today."}
        return review(engine.store, engine.symbol, day, strike, opt)

    def missed(self, symbol: str) -> dict | None:
        """Kept for a minute: it runs the rules over four months of prices."""
        engine = self._engines.get(symbol.upper())
        if engine is None:
            return None
        with self._missed_lock:
            at, result = self._missed.get(engine.symbol, (0.0, {}))
            if time.time() - at > 60:
                result = missed(engine.store, engine.symbol, now_india())
                self._missed[engine.symbol] = time.time(), result
            return result

    def delayed(self, symbol: str) -> dict | None:
        """Kept for an hour; the day changes once a day."""
        engine = self._engines.get(symbol.upper())
        if engine is None:
            return None
        with self._missed_lock:
            at, result = self._delayed.get(engine.symbol, (0.0, {}))
            if time.time() - at > (3600 if "checked" in result else 60):
                result = delayed_day(engine.store, engine.symbol, now_india().date())
                self._delayed[engine.symbol] = time.time(), result
            return result

    def plays(self, symbol: str) -> dict | None:
        engine = self._engines.get(symbol.upper())
        return engine.cards() if engine else None

    def _reading(self) -> Store:
        if self._reader is None:
            self._reader = Store(self._url)
        return self._reader

    def structure(self, symbol: str, frame: str) -> dict | None:
        """One chart with its zones and their lives, its parent, and the longer liquidity; and the facts in words. Kept for a minute."""
        engine = self._engines.get(symbol.upper())
        if engine is None:
            return None
        with self._views_lock:
            at, seen = self._views.get((engine.symbol, frame), (0.0, None))
            if seen is None or time.time() - at > 55:
                minutes = self._reading().candles(engine.symbol)
                seen = zones.view(engine.symbol, minutes, frame)
                if seen:
                    far = minutes[-1].ts - dt.timedelta(days=65)
                    known = read_map(engine.symbol, [c for c in minutes if c.ts >= far], minutes[-1].ts.date(), self._reading().official_closes(engine.symbol))
                    side = engine.finder.plan.view()
                    names = lambda s: sorted({(x["price"], x["name"]) for x in known["levels"] if x["side"] == s and x["state"] == "OPEN"}
                                             | {(x["price"], "equal highs or lows" if x["equal"] else "15-minute swing") for x in known["pools"] if x["side"] == s}, key=lambda x: abs(x[0] - known["price"]))
                    ahead = {s: [{"price": p, "name": n} for p, n in names(s) if (p > known["price"]) == (s == "BSL")][:3] for s in ("BSL", "SSL")}
                    seen |= {"side": side["side"], "bias": side["bias"], "range": known["range"], "sequence": known["structure"],
                             "story": zones.story(side["side"], side["bias"], known["price"], ahead["BSL"], ahead["SSL"], known["structure"]["15"], seen["inducement"], known["events"])}
                self._views[engine.symbol, frame] = time.time(), seen
            return seen or {"error": "Not enough prices are stored for this chart yet."}

    def card_plan(self, card_id: str) -> dict | None:
        """Research for one card: three targets and the strikes side by side, from what was known at its minute."""
        if card_id in self._plans:
            return self._plans[card_id]
        store = self._reading()
        card = store.card(card_id)
        if card is None:
            return None
        at = dt.datetime.fromisoformat(card["found_at"])
        minutes = [c for c in store.candles(card["symbol"]) if c.ts < at]
        out = tiers.plan(card["symbol"], card, minutes, {d: c for d, c in store.official_closes(card["symbol"]).items() if d < at.date()})
        first = next((r["price"] for r in out.get("rows", []) if r.get("price")), None)
        out["strikes"] = tiers.strikes(card["symbol"], card, store.option_day(card["symbol"], at.date()), first)
        if len(self._plans) > 200:
            self._plans.clear()
        self._plans[card_id] = out
        return out

    def start_zones(self) -> None:
        """Keeps the lives of NIFTY's zones in the database, every quarter of an hour. A failure is tried again and stops nothing else."""
        def work():
            while True:
                time.sleep(60 if not self._engines else 5)
                try:
                    if self._engines:
                        store = self._reading()
                        for symbol in sorted(TRADED):
                            minutes = store.candles(symbol)
                            if minutes:
                                days = zones.day_candles(minutes)
                                for frame in ("15", "30", "60", "day"):
                                    bars, step = zones.chart_bars(minutes, frame, days)
                                    store.save_zones(symbol, frame, zones.Chart(bars, step).zones, zones.VERSION, now_india())
                        time.sleep(900)
                except Exception:
                    logger.exception("❌ The zones were not stored")
                    time.sleep(300)
        threading.Thread(target=work, name="Zones", daemon=True).start()

    def charts(self, symbol: str, option: str | None, expiry: dt.date | None, until: dt.datetime | None) -> dict | None:
        """Both charts of a trade, and the liquidity map. "25650 CE" with its expiry, or none of them."""
        engine = self._engines.get(symbol.upper())
        if engine is None:
            return None
        contract = None
        if bool(option) != bool(expiry):  # never another contract than the one asked for
            return {"error": "The option's expiry is not known, so its chart cannot be shown."}
        if option:
            strike, opt = option.split()
            contract = OptionContract(engine.symbol, expiry, float(strike), opt)
        return two_charts(engine.store, engine.symbol, now_india(), contract, until)

    def history(self, symbol: str, days: int) -> dict | None:
        """Every setup of these days. The engine reads all stored days once, at its start."""
        engine = self._engines.get(symbol.upper())
        if engine is None:
            return None
        if engine.past is None:
            return {"state": "WORKING" if engine.learning and engine.learning.is_alive() else "FAILED"}
        return {"state": "READY", **history.trades(engine.past, engine.symbol, now_india().date() - dt.timedelta(days=days))}

    def validation(self, symbol: str, first: dt.date, last: dt.date) -> dict | None:
        engine = self._engines.get(symbol.upper())
        return engine and engine.validation(first, last)

    def last_candle(self, symbol: str) -> str | None:
        engine = self._engines.get(symbol.upper())
        return engine.last.isoformat() if engine and engine.last else None

    def performance(self, symbol: str) -> dict | None:
        engine = self._engines.get(symbol.upper())
        return None if engine is None or engine.past is None else performance.rows(engine.past, engine.symbol)

    def replay(self, symbol: str, at: dt.datetime) -> dict | None:
        engine = self._engines.get(symbol.upper())
        return engine and history.replay(engine.store, engine.symbol, at)

    def outlook(self, symbol: str) -> dict | None:
        engine = self._engines.get(symbol.upper())
        return engine and (outlook(engine.symbol, engine.store.candles(engine.symbol, now_india() - dt.timedelta(days=12)), engine.store.official_closes(engine.symbol)) or {"error": "No prices are stored yet. Connect Angel One once."})

    def cards(self, first: dt.date, last: dt.date) -> dict | None:
        """Every card of these days, of every index, whether it was bought or not."""
        if not self._engines:
            return None
        oldest, cards = next(iter(self._engines.values())).store.cards_between(first, last)
        return {"oldest": oldest and oldest.isoformat(), "cards": cards}

    def watched(self) -> list[dict] | None:
        """The indices that are only looked at: today's side and setups."""
        return [e.cards() for e in self._engines.values() if not e.trades] if self._engines else None

    def read_chain(self, chain: dict) -> dict:
        """Works without the database too; then only the change since the day before is missing."""
        symbol, expiry = chain["symbol"], dt.date.fromisoformat(chain["expiry"])
        at = dt.datetime.fromisoformat(chain["asOf"]) if chain.get("asOf") else now_india()
        before = {}
        if self._engines:
            try:
                before = next(iter(self._engines.values())).store.open_interest_before(symbol, expiry, at.date())
            except Exception:
                logger.exception("❌ No open interest from the day before")
        return read_chain(symbol, chain["lot"], chain["spot"], expiry, at, chain["rows"], before)
