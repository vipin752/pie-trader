"""A broker's own trade statement as plain rows, for the import into a user's private history. Reads only: nothing is kept
here, and it is not known whose file it is beyond the client code that the file names."""
from __future__ import annotations

import datetime as dt
import io
import re
import zipfile

from .charges_book import _symbol

MAX_ROWS = 50_000
MAX_UNPACKED = 60_000_000     # an xlsx is a zip file; a small one can unpack to gigabytes
_PERIOD = re.compile(r"(\d{1,2}-\w{3}-\d{2,4})\D+?(\d{1,2}-\w{3}-\d{2,4})")


class NotAStatement(ValueError):
    """In words for the user."""


def _day(value) -> dt.date | None:
    if isinstance(value, dt.datetime):
        return value.date()
    for length, form in ((10, "%Y-%m-%d"), (10, "%d-%m-%Y"), (11, "%d-%b-%Y"), (9, "%d-%b-%y")):
        try:
            return dt.datetime.strptime(str(value).strip()[:length], form).date()
        except ValueError:
            continue
    return None


def _exchange(name) -> str:
    """NSEFO, NSEEQ and NFO are all NSE: the broker's API and its files name them differently."""
    name = str(name).upper()
    return {"NFO": "NSE", "BFO": "BSE"}.get(name, name[:3] if name[:3] in ("NSE", "BSE", "MCX") else name)


def _row(day, exchange, side, contract, qty, price, trade_id, order_id, charges) -> dict:
    return {"day": day.isoformat(), "time": None, "exchange": _exchange(exchange), "side": side.upper(), "contract": contract, "qty": int(float(qty)),
            "price": round(float(price), 4), "tradeId": str(trade_id).strip(), "orderId": str(order_id).strip() or None, "charges": charges}


def _angel(sheet: list[tuple]) -> dict:
    """'Trades and charges': every fill with its charges. The brokerage of an order is on a row of its own, with no quantity."""
    client, period, at, rows, of_order = "", (None, None), None, [], {}
    for i, r in enumerate(sheet):
        first = r[0] if r else None
        if first == "ClientCode":
            client = str(r[1] or "").strip()
        elif first == "StartDate" and i + 1 < len(sheet):
            period = _day(sheet[i + 1][0]), _day(sheet[i + 1][1])
        elif first == "Scrip/Contract":
            at = {name: n for n, name in enumerate(r) if name}
        elif at and r[at["Buy/Sell"]] in ("Buy", "Sell"):
            side, day, order = r[at["Buy/Sell"]], _day(r[at["Date"]]), str(r[at["Order ID"]] or "")
            cost = sum(float(r[n] or 0) for n in range(at["Brokerage"], at["Order Type"]))
            if not r[at["Quantity"]]:
                of_order[day, order] = of_order.get((day, order), 0.0) + cost
                continue
            rows.append(_row(day, r[at["Exchange"]], side, _symbol(str(r[0])), r[at["Quantity"]], r[at[f"{side} Price"]], r[at["Trade ID"]] or "", order, cost))
    for x in rows:     # the order's brokerage goes to its first fill, so that the sum is the broker's own
        x["charges"] = round(x["charges"] + of_order.pop((dt.date.fromisoformat(x["day"]), x["orderId"] or ""), 0.0), 4)
    return {"provider": "angel", "client": client, "period": period, "rows": rows, "unplaced": round(sum(of_order.values()), 2)}


def _mirae(sheet: list[tuple]) -> dict:
    client, period, table, rows = "", (None, None), False, []
    for r in sheet:
        cells = [c for c in r if c is not None]
        if cells and str(cells[0]).startswith("Client ID") and len(cells) > 1:
            client = str(cells[1]).strip()
        elif cells and str(cells[0]).startswith("Trade History Period"):
            m = _PERIOD.search(" ".join(map(str, cells[1:])))
            period = (_day(m[1]), _day(m[2])) if m else period
        elif r and r[0] == "Trade Date":
            table = True
        elif table and r[0] and r[2] in ("Buy", "Sell"):
            rows.append(_row(_day(r[0]), r[1], r[2], str(r[3]).strip(), r[4], r[5], r[6] or "", "", None))
    return {"provider": "mirae", "client": client, "period": period, "rows": rows, "unplaced": 0.0}


def read_statement(data: bytes) -> dict:
    """{provider, client, from, to, rows, withoutId, unplaced}. Raises NotAStatement."""
    import openpyxl

    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(f.file_size for f in z.infolist()) > MAX_UNPACKED:
                raise NotAStatement("This file is too large. Choose a shorter period at your broker.")
        book = openpyxl.load_workbook(io.BytesIO(data), read_only=False, data_only=True)
    except NotAStatement:
        raise
    except Exception as e:
        raise NotAStatement("This is not a readable Excel file (.xlsx).") from e
    sheet = [tuple(r) for r in book.worksheets[0].iter_rows(values_only=True, max_row=MAX_ROWS + 200)]
    try:
        out = _angel(sheet) if book.sheetnames[0] == "TradesAndCharges" else _mirae(sheet)
    except (KeyError, TypeError, ValueError, IndexError, AttributeError) as e:
        raise NotAStatement("This statement has a layout that PIE Trader does not know, so nothing was taken from it.") from e
    rows = out["rows"]
    if not rows or not out["client"]:
        raise NotAStatement("No trades were found. Use Angel One's 'Trades and charges' or Mirae Asset's 'Trade history' as an Excel file.")
    if len(rows) > MAX_ROWS:
        raise NotAStatement("This file has too many trades. Choose a shorter period at your broker.")
    known = [x for x in rows if x["tradeId"]]     # without the exchange's number a trade cannot be recognised a second time
    days = sorted(x["day"] for x in rows)
    first, last = out["period"]
    return {"provider": out["provider"], "client": out["client"], "from": first.isoformat() if first else days[0], "to": last.isoformat() if last else days[-1],
            "periodFromFile": bool(first and last), "rows": known, "withoutId": len(rows) - len(known), "unplaced": out["unplaced"]}
