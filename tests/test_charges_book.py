import datetime as dt

import openpyxl
import pytest

from pie_trader.parsers import load_charges_book, load_trades
from pie_trader.pnl import build_episodes

HEAD = ["Scrip/Contract", "Buy/Sell", "Buy Price", "Sell Price", "Quantity", "Brokerage", "GST", "STT", "Sebi Tax",
        "Exchange Turnover Charges", "Stamp Duty", "Other Charges", "IPFT Charges", "Order Type", "Segment", "Exchange",
        "Order ID", "Trade ID", "Date"]


def test_reads_fills_and_exact_charges(tmp_path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "TradesAndCharges"
    ws.append(["ClientCode", "TEST"])
    ws.append(HEAD)
    name, day = "OPTIDX NIFTY Jan 6 2026 26000.00 CE (BT)", dt.datetime(2026, 1, 5)
    tail = ["Intraday", "FUTURES", "NSE"]
    ws.append([name, "Sell", "", 120.0, 65, 0, 0.5, 8, 0, 3, 0, 0, 0, *tail, "2", "900", day])
    ws.append([name, "Buy", 0, "", 0, 20, 3.6, 0, 0, 0, 0, 0, 0, *tail, "1", "", day])
    ws.append([name, "Buy", 100.0, "", 65, 0, 0.4, 0, 0, 2, 0, 0, 0, *tail, "1", "100", day])
    path = tmp_path / "book.xlsx"
    wb.save(path)
    trades, charges = load_charges_book(path)
    assert [t.side for t in trades] == ["Buy", "Sell"] and charges == pytest.approx(37.5)
    (e,) = build_episodes(load_trades(path))
    assert (e.symbol, e.pnl) == ("NIFTY 06 JAN 2026 26000 CE", 1300)
