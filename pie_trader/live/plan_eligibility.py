"""Which plans a setup can carry at all: the one place in Python. finder.py, the selector and the past days ask here.

Money is not decided here. `needs` tells what the Java Risk Engine will ask for; its answer is the permission.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import asdict, dataclass

from .plays import DAY_END, LOTS, PLAYS

ONLY_ON_EXPIRY = 10
# As in the Risk Engine's application.yml; tests/test_rules_agree.py fails when they differ.
APPROVED_FOR_SIX, APPROVED_FOR_TEN, APPROVED_FOR_TEN_ON_EXPIRY = 200_000, 300_000, 200_000


@dataclass(frozen=True)
class Eligibility:
    plan: int
    eligible: bool
    required: float            # NIFTY points from the entry to the last target
    available: float           # points to the far level
    level: str
    minutes_left: int
    lots: int
    cost: int | None           # rupees for these lots; None without an option
    needs: int                 # approved amount the Risk Engine asks for, in rupees
    reason: str                # empty when eligible

    def shown(self) -> dict:
        return asdict(self)


def has_room(entry: float, far: float, risk: float, plan: int) -> bool:
    """1:3 is part of every setup: the nearest level is already three stops away, or there would be none."""
    return plan == 3 or risk > 0 and abs(far - entry) / risk >= plan


def minutes_left(at: dt.datetime) -> int:
    return max(0, int((dt.datetime.combine(at.date(), DAY_END) - at).total_seconds() // 60))


def eligibility(setup, expiry_day: bool, purchase=None) -> dict[int, Eligibility]:
    out, left = {}, minutes_left(setup.found_at)
    for n in PLAYS:
        room = has_room(setup.entry, setup.far_level[1], setup.risk, n)
        reason = "On expiry day only 1:10 is allowed." if expiry_day and n != ONLY_ON_EXPIRY else \
            f"No room for 1:{n}: {setup.far_level[0]} is only {abs(setup.far_level[1] - setup.entry) / setup.risk:.1f} times the stop away." if not room else \
            "Everything is sold at this time." if not left else ""
        needs = 0 if n == 3 else APPROVED_FOR_SIX if n == 6 else APPROVED_FOR_TEN_ON_EXPIRY if expiry_day else APPROVED_FOR_TEN
        out[n] = Eligibility(n, not reason, round(n * setup.risk, 2), round(abs(setup.far_level[1] - setup.entry), 2), setup.far_level[0], left, LOTS[n],
                             purchase and round(purchase.entry * purchase.lot * LOTS[n]), needs, reason)
    return out
