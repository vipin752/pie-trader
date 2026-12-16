"""Broker 'TradesAndCharges' xlsx: every fill with its exact charges, no clock times."""
from __future__ import annotations

import datetime as dt
import re
import warnings

from ..models import Trade
from ._seq import assign_seq_from_trade_id

_OPTION = re.compile(r"^OPT\w+ (\S+) (\w{3}) +(\d+) (\d{4}) ([\d.]+) (CE|PE)")


def _symbol(contract: str) -> str:
    m = _OPTION.match(contract)
    if not m:
        return contract.strip()
    name, month, day, year, strike, opt = m.groups()
    return f"{name} {int(day):02d} {month.upper()} {year} {float(strike):g} {opt}"


def load_charges_book(path) -> tuple[list[Trade], float]:
    """The fills, and everything charged on them."""
    import openpyxl

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        sheet = openpyxl.load_workbook(path, data_only=True).worksheets[0]
    trades, charges, at = [], 0.0, None
    for r in sheet.iter_rows(values_only=True):
        if r and r[0] == "Scrip/Contract":
            at = {name: i for i, name in enumerate(r) if name}
            continue
        if at is None or r[at["Buy/Sell"]] not in ("Buy", "Sell"):
            continue
        charges += sum(float(r[i] or 0) for i in range(at["Brokerage"], at["Order Type"]))
        if not r[at["Quantity"]]:
            continue  # the order's brokerage, on a row of its own
        side, day = r[at["Buy/Sell"]], r[at["Date"]]
        trades.append(Trade(day.date() if isinstance(day, dt.datetime) else dt.date.fromisoformat(str(day)[:10]),
                            r[at["Exchange"]], side, _symbol(r[0]), int(r[at["Quantity"]]), float(r[at[f"{side} Price"]]),
                            str(r[at["Trade ID"]])))
    if not trades:
        raise ValueError("No trades found in this file.")
    return assign_seq_from_trade_id(trades), charges
