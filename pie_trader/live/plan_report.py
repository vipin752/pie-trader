"""The research report about the three plans, from the stored prices:

    python -m pie_trader.live.plan_report > docs/OPTION_PLAN_SELECTOR_VALIDATION_TABLES.md

Every figure is worked out again from the option candles in the database. Net means after brokerage and taxes.
"""
from __future__ import annotations

import os
import sys
from collections import Counter

from .evidence import advantage, summary, time_to_target, with_slippage
from .history import run
from .limits import with_limits
from .option_outcomes import usable
from .selector import WAIT

PERIODS = (("Training, 2021 to 2023", "2021", "2024"), ("Validation, 2024", "2024", "2025"), ("Unseen, 2025 and 2026", "2025", "2100"))
PLANS = (3, 6, 10)
SLIPPAGE = (0.25, 0.5, 1.0)


def _r(x) -> str:
    return "–" if x is None else f"{x:+.2f}".replace("-", "−")


def _p(x) -> str:
    return "–" if x is None else f"{x:.0%}"


def _why(reason: str) -> str:
    if not reason[:1].isdigit():
        return reason.rstrip(".")
    said = reason.split(": ", 1)[1].rstrip(".")
    return "First strike: " + ("the stop is closer than 6% of its price" if said.startswith("the stop is only") else "the stop is more than 10% of its price" if said.startswith("the stop risks") else said)


def _table(head: list[str], rows: list[list]) -> list[str]:
    return ["| " + " | ".join(head) + " |", "|" + "---|" * len(head), *("| " + " | ".join(str(c) for c in r) + " |" for r in rows), ""]


def _plans(records: list[dict], plans=PLANS) -> list[list]:
    out = []
    for n in plans:
        s = summary(records, n)
        if not s["trades"]:
            continue
        weeks = s["range_weeks"]
        out.append([f"1:{n}", s["trades"], f"{s['wins']} / {s['losses']} / {s['even']}", _r(s["gross_average"]), _r(s["average"]), f"{_r(s['range'][0])} to {_r(s['range'][1])}",
                    f"{_r(weeks[0])} to {_r(weeks[1])}" if weeks else "–", _r(s["median"]), f"{s['net']:,}", f"{s['fall']:.1f}",
                    f"{_p(s['target'])} ({_p(s['target_range'][0])} to {_p(s['target_range'][1])})", _p(s["stop"]), _p(s["buying_price"])])
    return out


HEAD = ["Plan", "Trades", "Won / lost / even", "Gross R", "Net R", "95% range", "95% range by weeks", "Median", "Net rupees", "Deepest fall, R", "Last target reached", "First stop", "Stop at buying price"]


def report(past: dict) -> str:
    good, left = usable(past["records"])
    normal, expiry = [r for r in good if not r["expiry_day"]], [r for r in good if r["expiry_day"]]
    lines, taken = past["lines"], [x for x in past["lines"] if x["result"] != "REJECTED"]
    part = lambda rows, a, b: [r for r in rows if a <= r["at"] < b]
    out = [f"Prices from {past['days'][0]['day']} to {past['days'][-1]['day']}. {len(past['days'])} days had a setup; option prices are stored for {sum(d['prices'] for d in past['days'])} of them.", "",
           f"{len(lines)} setups, {len(taken)} traded. Evidence: {len(good)} trades. Left out: " + ", ".join(f"{n} {w}" for w, n in left.items() if w != "later") + ".", "",
           f"The plan that ran was the selector's in {sum(x['plan'] == x['selector'] for x in taken)} of {len(taken)} trades. WAIT had a trade in {sum(x['selector'] == WAIT for x in taken)} cases.", "",
           "### Why setups were not traded", "", *_table(["Reason", "Setups"], Counter(_why(x["reason"]) for x in lines if x["result"] == "REJECTED").most_common(12)),
           "### Normal days: the three plans on the same trades", "", *_table(HEAD, _plans(normal)),
           "### Expiry days", "", *_table(HEAD, _plans(expiry))]
    out += ["### By period, normal days", ""] + _table(["Period", "Trades", *[f"1:{n}" for n in PLANS], "1:3, 95% range"], [
        [name, len(part(normal, a, b)), *[_r(summary(part(normal, a, b), n).get("average")) for n in PLANS], " to ".join(_r(x) for x in summary(part(normal, a, b), 3).get("range", [None, None]))] for name, a, b in PERIODS])
    out += ["### Does a bigger plan earn more than 1:3? Same trades, only those with room", ""] + _table(["Plan", "Period", "Trades", "More than 1:3, R", "95% range", "Proven"], [
        [f"1:{n}", name, a["trades"], _r(a["average"]), "–" if a["low"] is None else f"{_r(a['low'])} to {_r(a['high'])}", "yes" if a["proven"] else "no" if a["average"] is not None else "too few"]
        for n in (6, 10) for name, rows in [(p, part(normal, a, b)) for p, a, b in PERIODS] + [("All", normal)] for a in [advantage(rows, n)]])
    iv = [("IV below 10%", lambda r: r["iv"] and r["iv"] < 10), ("IV 10 to 16%", lambda r: r["iv"] and 10 <= r["iv"] < 16), ("IV 16% and more", lambda r: r["iv"] and r["iv"] >= 16)]
    groups = iv + [("Quiet market", lambda r: r["quiet"]), ("Normal movement", lambda r: not r["quiet"]), ("9:15 to 10:30", lambda r: r["session"] == 1), ("11:30 to 1:00", lambda r: r["session"] == 2),
                   ("1:30 to 3:00", lambda r: r["session"] == 3), ("Calls", lambda r: r["opt"] == "CE"), ("Puts", lambda r: r["opt"] == "PE")]
    out += ["### By market, normal days", ""] + _table(["Group", "Trades", *[f"1:{n}" for n in PLANS], "1:3, 95% range"], [
        [name, len(rows), *[_r(summary(rows, n).get("average")) for n in PLANS], " to ".join(_r(x) for x in summary(rows, 3).get("range", [None, None]))] for name, test in groups for rows in [[r for r in normal if test(r)]]])
    out += ["### Time to the last target, normal days", ""] + _table(["Plan", "Trades with room", "Reached", "Minutes: first quarter, middle, third quarter", "First stop first", "Buying price first", "Chart exit first", "Day's end first"], [
        [f"1:{n}", t["trades"], t["reached"], ", ".join("–" if m is None else f"{m:.0f}" for m in t["minutes"]), _p(t["stop_first"]), _p(t["buying_price_first"]), _p(t["structure_first"]), _p(t["day_end_first"])]
        for n in PLANS for t in [time_to_target(normal, n, 400)] if t["state"] == "READY"])
    marks = ("1", "2", "3", "5", "6", "8", "10")
    middle = lambda m: sorted(r["minutes_to"][m] for r in normal if m in r["minutes_to"])
    out += [f"Best point before the first stop, on average {summary(normal, 3)['mfe']:.2f} R, worst {summary(normal, 3)['mae']:.2f} R.", ""] + _table(["Went to", "Share of trades", "Middle time, minutes"], [
        [f"{m} R", _p(len(middle(m)) / len(normal)), middle(m)[len(middle(m)) // 2] if middle(m) else "–"] for m in marks])
    out += ["### Costs", "", "Spread is not in the stored prices, so it is not in any figure above. The last columns are assumptions: what is left if each purchase costs that much more and each sale brings that much less.", ""] + _table(
        ["Plan, normal days", "Gross R", "Net of brokerage and taxes", "Spread", *[f"Assumed {x}% a side" for x in SLIPPAGE]], [[f"1:{n}", _r(summary(normal, n)["gross_average"]), _r(summary(normal, n)["average"]), "not available", *[_r(with_slippage(normal, n, x)) for x in SLIPPAGE]] for n in PLANS])
    out += ["### With the Risk Engine's limits", ""] + _table(["Approved", "Lots for 1:3", "Traded", "Left out", "Net rupees", "Deepest fall, rupees"], [
        [f"{x['approved']:,.0f}", x["lots"], x["taken"], sum(x["refused"].values()), f"{x['net']:,}", f"{x['fall']:,}"] for a in (100_000, 200_000, 300_000) for x in [with_limits(taken, a)]])
    return "\n".join(out)


def main() -> None:
    url = os.getenv("POSTGRES_URL", "")
    if not url:
        sys.exit("POSTGRES_URL is not set.")
    from .store import Store
    past = run(Store(url), "NIFTY")
    if not past["days"]:
        sys.exit("No stored day had a setup. Load past prices first: python -m pie_trader.live.past_prices 2026 2025")
    print(report(past))


if __name__ == "__main__":
    main()
