import datetime as dt
import io

import openpyxl
import pytest

from pie_trader.live.performance import rows
from pie_trader.parsers.statement import NotAStatement, read_statement

HEAD = ["Scrip/Contract", "Buy/Sell", "Buy Price", "Sell Price", "Quantity", "Brokerage", "GST", "STT", "Sebi Tax",
        "Exchange Turnover Charges", "Stamp Duty", "Other Charges", "IPFT Charges", "Order Type", "Segment", "Exchange", "Order ID", "Trade ID", "Date"]
NAME, TAIL = "OPTIDX NIFTY Jan 6 2026 26000.00 CE (BT)", ["Intraday", "FUTURES", "NSE"]


def book(title, lines) -> bytes:
    wb = openpyxl.Workbook()
    wb.active.title = title
    for line in lines:
        wb.active.append(line)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def angel(*fills, client="V1234567") -> bytes:
    return book("TradesAndCharges", [["ClientCode", client], ["StartDate", "EndDate"], ["2026-01-01 00:00:00.0", "2026-01-31 00:00:00.0"], HEAD, *fills])


DAY = dt.datetime(2026, 1, 5)
SELL = [NAME, "Sell", "", 120.0, 65, 0, 0.5, 8, 0, 3, 0, 0, 0, *TAIL, "2", "900", DAY]
BUY = [NAME, "Buy", 100.0, "", 65, 0, 0.4, 0, 0, 2, 0, 0, 0, *TAIL, "1", "100", DAY]
BROKERAGE = [NAME, "Buy", 0, "", 0, 20, 3.6, 0, 0, 0, 0, 0, 0, *TAIL, "1", "", DAY]


def test_angel_ones_statement_keeps_every_rupee_of_charges():
    s = read_statement(angel(SELL, BROKERAGE, BUY, [*BUY[:17], "101", DAY]))
    assert (s["provider"], s["client"], s["from"], s["to"], s["periodFromFile"]) == ("angel", "V1234567", "2026-01-01", "2026-01-31", True)
    assert [r["contract"] for r in s["rows"]] == ["NIFTY 06 JAN 2026 26000 CE"] * 3
    buy = next(r for r in s["rows"] if r["tradeId"] == "100")
    assert buy == {"day": "2026-01-05", "time": None, "exchange": "NSE", "side": "BUY", "contract": "NIFTY 06 JAN 2026 26000 CE", "qty": 65, "price": 100.0,
                   "tradeId": "100", "orderId": "1", "charges": 26.0}, "the order's brokerage is on its first fill only"
    assert sum(r["charges"] for r in s["rows"]) == pytest.approx(11.5 + 23.6 + 2 * 2.4) and s["unplaced"] == 0


def test_brokerage_without_its_trade_is_said_and_a_trade_without_a_number_is_counted_out():
    s = read_statement(angel(SELL, [*BROKERAGE[:16], "77", "", DAY], [*BUY[:17], "", DAY]))
    assert s["unplaced"] == 23.6 and s["withoutId"] == 1 and len(s["rows"]) == 1


def test_miraes_statement():
    s = read_statement(book("Trade History", [[None], ["Client ID :", "MA0000001"], ["Trade History Period :", "15-Sep-26 To 16-Dec-26"],
                            ["Trade Date", "Exchange", "Buy / Sell", "Scrip / Contract", "Qty", "Price", "Trade Id"],
                            ["13-11-2026", "BSEFO", "Buy", "SENSEX 19 NOV 2026 84000 CE", "20", "60.00", "100"], ["NOTE: footer"]]))
    assert (s["provider"], s["client"], s["from"], s["to"]) == ("mirae", "MA0000001", "2026-09-15", "2026-12-16")
    assert s["rows"][0]["exchange"] == "BSE" and s["rows"][0]["charges"] is None, "Mirae's file has no charges, so none are made up"


@pytest.mark.parametrize("data", [b"", b"not excel", book("Sheet", [["a", "b"]]), angel(), angel(SELL, client=""), angel([NAME, "Sell", "", "x", "y", *SELL[5:]])])
def test_anything_else_is_refused_in_words(data):
    with pytest.raises(NotAStatement):
        read_statement(data)


def test_a_small_file_that_unpacks_to_gigabytes_is_refused(monkeypatch):
    monkeypatch.setattr("pie_trader.parsers.statement.MAX_UNPACKED", 100)
    with pytest.raises(NotAStatement, match="too large"):
        read_statement(angel(SELL))


def test_past_results_are_rows_of_taken_trades_only():
    t = {"at": "2026-11-02T10:05:00", "kind": "pullback", "plan": 3, "gross_r": 2.1, "r": 2.0, "result": "WIN", "option": "25000 CE", "net": 7000}
    out = rows({"lines": [t, {"at": "2026-11-02T11:05:00", "result": "REJECTED"}], "days": [{"day": "2026-11-02", "prices": True}, {"day": "2026-11-03", "prices": False}]}, "NIFTY")
    assert out == {"symbol": "NIFTY", "from": "2026-11-02", "to": "2026-11-03", "daysWithSetups": 2, "daysWithPrices": 1, "setups": 2,
                   "trades": [{"day": "2026-11-02", "strategy": "pullback", "plan": 3, "grossR": 2.1, "netR": 2.0}]}
