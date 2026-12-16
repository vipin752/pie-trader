"""Every index the gateway follows must be known here with the same numbers."""
import re
from pathlib import Path
from unittest.mock import MagicMock, patch

from config.constants import SUPPORTED_SYMBOLS
from option_intelligence.config.contract_config import get_lot_size, strike_gap
from option_intelligence.engine.atm_engine import ATMEngine
from option_intelligence.engine.option_engine import OptionEngine

PROPERTIES = (Path(__file__).parents[2] / "backend/pietrader-gateway/src/main/resources/application.properties").read_text(encoding="utf-8")


def setting(key: str) -> str:
    return re.search(rf"^{re.escape(key)}=(.*)$", PROPERTIES, re.M).group(1).strip()


def test_the_same_indices_and_lots_as_the_gateway():
    watched = re.search(r":(.*)}", setting("angel.watch.symbols")).group(1).split(",")
    assert watched == SUPPORTED_SYMBOLS
    for symbol in watched:
        assert get_lot_size(symbol) == int(setting(f"trading.lot-size.{symbol}")), symbol


def test_strikes_come_from_the_chain():
    strikes = [79000, 79500, *range(79800, 80500, 100), 81000]
    atm, rows = ATMEngine().filter_atm_window(80149, [{"strike": k} for k in strikes], "SENSEX", window=2)
    assert atm == 80100 and [r["strike"] for r in rows] == [79900, 80000, 80100, 80200, 80300]
    assert strike_gap(strikes, 80149) == 100
    assert strike_gap(range(13000, 13200, 25), 13062.6) == 25
    assert strike_gap([80100], 80149) == 0


def chain(spot, gap):
    base = round(spot / gap) * gap
    return [{"strike": base + n * gap, "call_ltp": 100.0, "put_ltp": 100.0, "call_iv": 14.0, "put_iv": 14.0, "call_oi": 1000, "put_oi": 1000,
             "call_volume": 100, "put_volume": 100, "call_bid": 99.0, "put_bid": 99.0, "call_ask": 101.0, "put_ask": 101.0,
             "call_chg_oi": 0, "put_chg_oi": 0} for n in range(-10, 11)]


def test_one_index_is_never_compared_with_another():
    engine = OptionEngine()
    for spot in (26100, 26110):
        nifty = engine.analyze(spot, chain(spot, 50), "NIFTY", ["2026-12-22"])
        sensex = engine.analyze(spot * 3, chain(spot * 3, 100), "SENSEX", ["2026-12-24"])
    assert "error" not in nifty and "error" not in sensex
    assert engine.previous_spot == {"NIFTY": 26110, "SENSEX": 78330}
    assert engine.previous_rows["NIFTY"][0]["strike"] < 30000 < engine.previous_rows["SENSEX"][0]["strike"]
    assert {k: len(v) for k, v in engine.historical_engine.pcr_history.items()} == {"NIFTY": 2, "SENSEX": 2}


def test_sensex_is_never_asked_from_nse():
    from option_intelligence.service import option_service as module
    with patch.object(module.OptionService, "_init_kafka", return_value=None), patch.object(module, "NSEOptionScraper") as scraper, \
            patch.object(module.Settings, "DATA_MODE", "NSE"):
        scraper.return_value.fetch = MagicMock(return_value=None)
        service = module.OptionService()
        assert service.get_option_summary("SENSEX", publish=False)["error"] == "No option chain data"
        scraper.return_value.fetch.assert_not_called()
        service.get_option_summary("NIFTY", publish=False)
        scraper.return_value.fetch.assert_called_once_with("NIFTY")
