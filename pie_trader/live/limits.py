"""What the Risk Engine's limits would have left of past trades, for one approved amount. For research only:
it decides nothing. The numbers are those of the engine's application.yml (tests/test_rules_agree.py)."""
from __future__ import annotations

import datetime as dt

from .execution_cost import charges
from .option_outcomes import MINUTE, word
from .plan_eligibility import APPROVED_FOR_SIX, APPROVED_FOR_TEN, APPROVED_FOR_TEN_ON_EXPIRY
from .plays import LOTS

SMALL_BELOW, SMALL_DAY_PCT, DAY_PCT, WEEK_PCT = 100_000, 10, 5, 5
TRADES_A_DAY, LOSSES_IN_A_ROW, COOLDOWN = 3, 2, 15


def with_limits(lines: list[dict], approved: float) -> dict:
    """`lines`: traded lines of history.run, oldest first. A smaller plan is not put in the place of one that needs more
    money: such a trade is left out and counted."""
    day_limit = approved * (SMALL_DAY_PCT if approved < SMALL_BELOW else DAY_PCT) / 100
    week_limit = max(approved * WEEK_PCT / 100, day_limit)
    usual, kept, refused = 6 if approved >= APPROVED_FOR_SIX else 3, [], {}
    day = week = None
    today = this_week = 0.0
    count = row = 0
    quiet_until = None
    for t in lines:
        at = dt.datetime.fromisoformat(t["at"])
        if at.date() != day:
            day, today, count, row, quiet_until = at.date(), 0.0, 0, 0, None
        if at.isocalendar()[:2] != week:
            week, this_week = at.isocalendar()[:2], 0.0
        lots = 10 if t["plan"] == 10 else usual
        size, needed = lots / t["lots"], APPROVED_FOR_TEN_ON_EXPIRY if t["expiry_day"] else APPROVED_FOR_TEN
        risk, cost = (t["entry"] - t["stop"]) * t["units"] * size, t["entry"] * t["units"] * size
        why = "more money needed for this plan" if t["plan"] == 10 and approved < needed or lots < LOTS[t["plan"]] else \
            "costs more than approved" if cost > approved else "trades of the day used" if count >= TRADES_A_DAY else "losses in a row" if row >= LOSSES_IN_A_ROW else \
            "waiting after a loss" if quiet_until and at < quiet_until else "daily loss limit" if risk > day_limit + min(0.0, today) else \
            "weekly loss limit" if this_week <= -week_limit or this_week < 0 and risk > week_limit + this_week else ""
        if why:
            refused[why] = refused.get(why, 0) + 1
            continue
        gross, bought = t["gross"] * size, cost
        net = round(gross - charges(bought, bought + gross, t["exits"] + 1))
        # As the Risk Engine: the limits count charges; a loss in a row and the pause after one go by the result before charges.
        count, today, this_week = count + 1, today + net, this_week + net
        row = row + 1 if gross < 0 else 0 if gross > 0 else row
        if gross < 0:
            quiet_until = dt.datetime.fromisoformat(t["ended"]) + MINUTE * COOLDOWN
        kept.append({"at": t["at"], "net": net, "r": t["r"], "result": word(t["r"])})
    total = top = fall = 0
    for k in kept:
        total += k["net"]
        top = max(top, total)
        fall = max(fall, top - total)
    return {"approved": approved, "taken": len(kept), "refused": refused, "net": total, "fall": fall, "wins": sum(k["result"] == "WIN" for k in kept), "lots": usual}
