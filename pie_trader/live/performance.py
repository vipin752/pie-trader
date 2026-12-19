"""The past trades of the rules, for the performance page. Rows only: com.pietrader.history in Java works out every figure,
so that past, paper and live results are measured in one way."""
from __future__ import annotations


def rows(past: dict, symbol: str) -> dict:
    """From `history.run`. R is in units of the first risk; `gross_r` is before charges."""
    taken = [t for t in past["lines"] if t["result"] != "REJECTED"]
    days = past["days"]
    return {"symbol": symbol, "from": days[0]["day"] if days else None, "to": days[-1]["day"] if days else None,
            "daysWithSetups": len(days), "daysWithPrices": sum(d["prices"] for d in days), "setups": len(past["lines"]),
            "trades": [{"day": t["at"][:10], "strategy": t["kind"], "plan": t["plan"], "grossR": t["gross_r"], "netR": t["r"]} for t in taken]}
