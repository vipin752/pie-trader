"""Which exit plan fits a setup: 1:3, 1:6, 1:10, or WAIT, with the reasons. The one decision that
live trading, past days and every page use.

It recommends. The Java Risk Engine allows or refuses, and the gateway sells by
the plan's fixed steps (plays.py, PlayBook.java). Nothing here changes those.

A bigger plan is taken on a normal day only when finished option trades prove that
it earned more than 1:3 on the same trades (evidence.py). Without proof it is 1:3.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

from .evidence import advantage, time_to_target
from .option_outcomes import Purchase, usable
from .plan_eligibility import eligibility, minutes_left
from .plays import DAY_END, PLAYS

WAIT = "WAIT"


@dataclass(frozen=True)
class TradePlanDecision:
    selected_plan: int | str                  # 3 | 6 | 10 | WAIT
    reason: str
    plans: dict                               # "3" → fits, for, against, advantage, time
    decided_at: dt.datetime
    expiry_day: bool
    option_contract: dict | None              # Purchase.identity; None when no option could be bought
    evidence: dict                            # how many option trades count, how many do not and why, and their period
    supports: tuple = ()
    missing: tuple = ()
    stale: tuple = ()
    conflicting: tuple = ()
    invalid_if: tuple = ()
    minutes_left: int = 0

    @property
    def eligible_plans(self) -> list[int]:
        return [int(n) for n, p in self.plans.items() if p["fits"]]

    @property
    def rejected_plans(self) -> list[int]:
        return [int(n) for n, p in self.plans.items() if not p["fits"]]

    def shown(self) -> dict:
        """For the card and the pages."""
        chosen = self.plans.get(str(self.selected_plan), {}).get("advantage")
        return {"plan": self.selected_plan, "why": self.reason, "plans": self.plans, "eligible": self.eligible_plans, "rejected": self.rejected_plans,
                "at": self.decided_at.isoformat(), "expiry_day": self.expiry_day, "contract": self.option_contract, "evidence": self.evidence,
                "interval": chosen and [chosen["low"], chosen["high"]], "supports": list(self.supports), "missing": list(self.missing), "stale": list(self.stale),
                "conflicting": list(self.conflicting), "invalid_if": list(self.invalid_if), "minutes_left": self.minutes_left}


def select(setup, records: list[dict], purchase: Purchase | None, refusal: str = "") -> TradePlanDecision:
    """`records`: option_outcomes.record of earlier trades; what was not finished at this minute is left out here.
    `purchase`: the option that would be bought. Without one, `refusal` says why, and the answer is WAIT."""
    at, day = setup.found_at, setup.found_at.date()
    expiry_day = purchase is not None and purchase.expiry == day
    known, left_out = usable(records, at)
    known = [r for r in known if bool(r.get("expiry_day")) == expiry_day]
    carries = eligibility(setup, expiry_day, purchase)
    left = minutes_left(at)
    plans, proven = {}, {}
    for n in PLAYS:
        good, bad, gain = [], [], None if n == 3 or expiry_day else advantage(known, n)
        can = carries[n]
        if can.eligible:
            good.append(f"Room for 1:{n}: {can.level} is {can.available:,.0f} points away, {can.required:,.0f} are needed.")
        else:
            bad.append(can.reason)
        if can.needs:
            good.append(f"Needs ₹{can.needs:,} approved; the Risk Engine checks it.")
        if n > 3 and not expiry_day:
            (good if gain["proven"] else bad).append(gain["says"])
        if can.eligible and (expiry_day or n == 3 or gain["proven"]):
            proven[n] = gain["low"] if gain else 0.0
        time = time_to_target([r for r in known if n in r["room"]], n, left)
        plans[str(n)] = {"fits": n in proven, "for": good, "against": bad, "advantage": gain, "time": time, "eligibility": can.shown()}
    items = setup.items()
    of = lambda *states: tuple(i["name"] for i in items if i["state"] in states)
    if purchase is None:
        choice, why = WAIT, refusal or "No option could be bought."
    elif not proven:
        choice, why = WAIT, "Expiry day: only 1:10 is allowed, and there is no room for it." if expiry_day else "No plan fits."
    else:
        choice = max(proven, key=proven.get)
        why = "Expiry day: only 1:10 is allowed, and there is room for it." if expiry_day else \
            "The standard plan; no bigger plan is proven better." if choice == 3 else f"1:{choice} earned more than 1:3 on the same past option trades."
    side = "below" if setup.side == "CE" else "above"
    days = sorted(r["at"][:10] for r in known)
    return TradePlanDecision(choice, why, plans, at, expiry_day, purchase.identity() if purchase else None,
                             {"trades": len(known), "from": days[0] if days else None, "to": days[-1] if days else None, "left_out": left_out},
                             tuple(i["name"] for i in items if i["for"]), of("MISSING"), of("STALE"), of("CONFLICTING"),
                             (f"The index trades {side} {setup.stop:,.2f}.", "Five minutes pass without an order.",
                              "The option's price has moved a quarter of its stop distance before the order.", f"It is {DAY_END:%H:%M}: everything is sold."), left)
