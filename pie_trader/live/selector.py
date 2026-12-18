"""Which exit plan fits a setup: 1:3, 1:6, 1:10, or WAIT, with the reasons.

It recommends. The Java Risk Engine allows or refuses, and the gateway sells by
the plan's fixed steps (plays.py, PlayBook.java). Nothing here changes those.

A bigger plan is taken only when finished setups prove that it earned more than
1:3 on the same setups: at least thirty of them, and the 95% range of the
difference above zero. No threshold is set by hand. On five years of NIFTY that
proof does not exist (docs/SELECTOR_STUDY.md), so 1:3 is the usual answer.
"""
from __future__ import annotations

import datetime as dt
import math

from .plays import DAY_END, MIN_HISTORY, PLAYS

WAIT = "WAIT"
# Minutes until half of the trades that got there had reached each target: docs/SELECTOR_STUDY.md.
USUAL_MINUTES = {3: 61, 6: 101, 10: 108}


def advantage(outcomes: list[tuple[int, dict]], play: int) -> dict | None:
    """What this plan earned more than 1:3 on the same setups, in R, with its 95% range."""
    d = [o[str(play)]["r"] - o["3"]["r"] for _, o in outcomes if str(play) in o and "3" in o]
    if len(d) < MIN_HISTORY:
        return None
    mean = sum(d) / len(d)
    half = 1.96 * math.sqrt(sum((x - mean) ** 2 for x in d) / (len(d) - 1) / len(d))
    return {"setups": len(d), "average": round(mean, 2), "low": round(mean - half, 2), "high": round(mean + half, 2)}


def select(setup, outcomes: list[tuple[int, dict]], expiry_day: bool, refusal: str = "") -> dict:
    """`refusal`: why no option could be bought. `expiry_day`: the option that was picked ends today."""
    at = setup.found_at
    left = max(0, int((dt.datetime.combine(at.date(), DAY_END) - at).total_seconds() // 60))
    room = abs(setup.far_level[1] - setup.entry) / setup.risk if setup.risk else 0
    plans, proven = {}, {}
    for n in PLAYS:
        good, bad, gain = [], [], None if n == 3 else advantage(outcomes, n)
        (good if n in setup.plays else bad).append(f"{'Room' if n in setup.plays else 'No room'} for 1:{n}: the far level {setup.far_level[0]} is {room:.1f} times the stop away.")
        (good if left >= USUAL_MINUTES[n] else bad).append(f"{left} minutes are left today; trades that reached 1:{n} usually needed {USUAL_MINUTES[n]}.")
        if expiry_day and n != 10:
            bad.append("On expiry day only 1:10 is allowed.")
        if n > 3 and not expiry_day:
            if gain is None:
                bad.append(f"Fewer than {MIN_HISTORY} finished setups: nothing proves that it earns more than 1:3.")
            else:
                (good if gain["low"] > 0 else bad).append(f"On {gain['setups']} finished setups it earned {gain['average']:+.2f}R against 1:3, likely between {gain['low']:+.2f} and {gain['high']:+.2f}"
                                                         + ("." if gain["low"] > 0 else ": not proven better."))
        fits = n in setup.plays and (n == 10 if expiry_day else n == 3 or (gain is not None and gain["low"] > 0))
        if fits:
            proven[n] = gain["low"] if gain else 0.0
        plans[str(n)] = {"fits": fits, "for": good, "against": bad, "advantage": gain}
    items = setup.items()
    of = lambda *states: [i["name"] for i in items if i["state"] in states]
    choice = WAIT if refusal or not proven else max(proven, key=proven.get)
    why = refusal or ("No plan fits." if not proven else
                      "Expiry day: only 1:10 is allowed, and there is room for it." if expiry_day else
                      "The standard plan; no bigger plan is proven better." if choice == 3 else f"1:{choice} earned more than 1:3 on the same past setups.")
    side = "below" if setup.side == "CE" else "above"
    return {"plan": choice, "why": why, "plans": plans, "supports": [i["name"] for i in items if i["for"]],
            "missing": of("MISSING"), "stale": of("STALE"), "conflicting": of("CONFLICTING"), "minutes_left": left,
            "invalid_if": [f"The index trades {side} {setup.stop:,.2f}.", "Five minutes pass without an order.",
                           "The option's price has moved a quarter of its stop distance before the order.", f"It is {DAY_END:%H:%M}: everything is sold."]}
