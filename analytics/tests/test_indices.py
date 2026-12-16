"""Every index the gateway follows must be known here with the same numbers."""
import re
from pathlib import Path
from unittest.mock import MagicMock, patch

from config.constants import STRIKE_GAPS, SUPPORTED_SYMBOLS
from market_data.atm_calculator import ATMCalculator
from option_intelligence.config.contract_config import get_lot_size

PROPERTIES = (Path(__file__).parents[2] / "backend/pietrader-gateway/src/main/resources/application.properties").read_text(encoding="utf-8")


def setting(key: str) -> str:
    return re.search(rf"^{re.escape(key)}=(.*)$", PROPERTIES, re.M).group(1).strip()


def test_the_same_indices_gaps_and_lots_as_the_gateway():
    watched = re.search(r":(.*)}", setting("angel.watch.symbols")).group(1).split(",")
    assert watched == SUPPORTED_SYMBOLS
    for symbol in watched:
        assert STRIKE_GAPS[symbol] == int(setting(f"angel.strike.gap.{symbol}")), symbol
        assert get_lot_size(symbol) == int(setting(f"trading.lot-size.{symbol}")), symbol


def test_sensex_nearest_strike():
    atm = ATMCalculator()
    atm.update_spot("SENSEX", 80149)
    assert atm.get_atm("SENSEX") == 80100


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
