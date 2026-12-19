"""One decision for a plan, from evidence on options that had finished, and the plan that is decided is the plan that runs."""
import dataclasses
import datetime as dt
import json
import os
import uuid

import pytest

from live_data import minutes
from pie_trader.live import history
from pie_trader.live.evidence import MIN_TRADES, advantage, chances
from pie_trader.live.option_outcomes import Purchase
from pie_trader.live.pastday import decide, option_charts, review
from pie_trader.live.plan_report import report
from pie_trader.live.plays import LOTS
from pie_trader.live.selector import WAIT, select
from pie_trader.live.store import Store
from test_live import T, setup
from test_pastday import Memory


def option(s, expiry=dt.timedelta(days=4)):
    return Purchase(s.id, "NIFTY", s.side, 25000, s.found_at.date() + expiry, 65, s.found_at, 200, 180)


def past(n, six=0.0, ten=0.0, three=0.0, start=T - dt.timedelta(days=400), room=(3, 6, 10), expiry_day=False):
    """n finished option trades, one a day, with a little scatter."""
    out = []
    for i in range(n):
        at = start + dt.timedelta(days=i)
        p = Purchase(f"{start:%y%m%d}-{i}", "NIFTY", "CE", 25000, at.date() + dt.timedelta(days=3), 65, at, 200, 180)
        wobble = (i % 3 - 1) * .1
        plan = lambda r: {"r": r, "gross_r": r, "hit": r > 0, "how": "TARGET" if r > 0 else "STOP", "minutes": 40, "ended": (at + dt.timedelta(minutes=41)).isoformat()}
        out.append({**p.identity(), "room": list(room), "expiry_day": expiry_day, "missing": 0, "error": None, "known": (at + dt.timedelta(minutes=41)).isoformat(),
                    "plans": {"3": plan(three), "6": plan(six + wobble), "10": plan(ten + wobble)}})
    return out


def plan(s, records, **k):
    return select(s, records, option(s, **k)).selected_plan


# ── the statistics ──
@pytest.mark.parametrize("n,six,proven", [
    (MIN_TRADES - 1, 5, False),        # too few
    (MIN_TRADES, 5, True),             # exactly enough, and clear
    (40, -.5, False),                  # worse
    (40, .01, False),                  # better on average, but the range reaches zero
    (40, .5, True)])
def test_a_bigger_plan_needs_proof(n, six, proven):
    s = setup()
    assert advantage(past(n, six), 6)["proven"] is proven and plan(s, past(n, six)) == (6 if proven else 3)


def test_plans_are_compared_on_the_same_trades_only():
    mixed = past(40, .5) + past(40, 9, start=T - dt.timedelta(days=300), room=(3,))
    assert advantage(mixed, 6)["trades"] == 40 and advantage(mixed, 6)["average"] == pytest.approx(.5, abs=.01), "without room for 1:6 a trade says nothing about it"
    assert plan(setup(), past(40, .5, .9)) == 10 and advantage(past(40, .5, three=.5), 6)["average"] == pytest.approx(0, abs=.01)


def test_what_had_not_finished_or_is_broken_does_not_count():
    s = setup()
    later = past(40, 5, start=s.found_at - dt.timedelta(minutes=10))        # the first one ends after the decision, the rest start after it
    d = select(s, later, option(s))
    assert d.selected_plan == 3 and d.evidence["trades"] == 0 and d.evidence["left_out"]["later"] == 40
    good = past(40, .5)
    assert select(s, good + later, option(s)) == dataclasses.replace(select(s, good, option(s)), evidence=select(s, good + later, option(s)).evidence), "the future changes nothing"
    d = select(s, good + good + [{"3": {"r": 9}}, {**good[0], "strike": None}] + [{**r, "setup_id": r["setup_id"] + "x", "missing": 2} for r in good[:5]], option(s))
    assert d.evidence == {"trades": 40, "from": good[0]["at"][:10], "to": good[-1]["at"][:10], "left_out": {"later": 0, "missing prices": 5, "no valid option": 2, "twice": 40}}


def test_years_of_study_do_not_reach_back():
    """Trades of 2025 and 2026 are no evidence for a decision of 2024."""
    s = dataclasses.replace(setup(), found_at=dt.datetime(2024, 6, 3, 10, 0))
    unseen = past(300, 5, start=dt.datetime(2025, 1, 1, 10, 0))
    old = past(35, 0, start=dt.datetime(2023, 1, 2, 10, 0))
    d = select(s, old + unseen, option(s))
    assert d.selected_plan == 3 and d.evidence["trades"] == 35 and d.evidence["to"] < "2024"


def test_chances_need_enough_option_trades():
    assert chances(past(MIN_TRADES - 1), False)["plays"] == {3: None, 6: None, 10: None}
    c = chances(past(40, 1, room=(3, 6)), False)
    assert c["plays"][10] is None and c["plays"][6]["trades"] == 40 and c["plays"][6]["low"] < c["plays"][6]["probability"] <= c["plays"][6]["high"] <= 1


# ── what it may never do ──
def test_expiry_day_room_and_refusals_hold_whatever_the_evidence_says():
    s, near, proof = setup(), setup(far=140.0), past(60, 5, 9)
    today = dt.timedelta(0)
    assert near.plays == [3] and plan(near, proof) == 3, "no room for the bigger ones"
    assert plan(s, [], expiry=today) == 10 and plan(near, proof, expiry=today) == WAIT
    d = select(s, proof, None, "Option writers are not known.")
    assert (d.selected_plan, d.reason, d.option_contract) == (WAIT, "Option writers are not known.", None)


def test_a_decision_is_complete_and_cannot_be_changed():
    s = setup()
    d = select(s, past(40, .5), option(s))
    with pytest.raises(dataclasses.FrozenInstanceError):
        d.selected_plan = 10
    assert sorted(d.eligible_plans + d.rejected_plans) == [3, 6, 10] and d.option_contract["strike"] == 25000 and d.decided_at == s.found_at
    shown = json.loads(json.dumps(d.shown()))
    assert shown["plan"] == 6 and shown["interval"][0] > 0 and shown["evidence"]["trades"] == 40 and shown["invalid_if"]
    assert all(p["for"] or p["against"] for p in shown["plans"].values())


# ── the decided plan is the one that runs ──
@pytest.fixture(scope="module")
def market():
    cs = minutes(90, 4)
    return cs, history.run(Memory(cs), "NIFTY")


@pytest.mark.parametrize("wanted,six,ten", [(3, 0, 0), (6, 3, 0), (10, 0, 3)])
def test_the_replay_runs_the_selectors_plan(market, wanted, six, ten):
    cs, _ = market
    store = Memory(cs)
    store.records = past(40, six, ten, start=cs[0].ts - dt.timedelta(days=100))
    seen = 0
    for day, setups, broken in history._walk(store, "NIFTY", None):
        for s, card in zip(setups, decide("NIFTY", setups, option_charts(store, "NIFTY", day), broken, store.records)):
            d = card["decision"]
            if d.selected_plan == WAIT:
                assert "trade" not in card and card["reason"] == d.reason
                continue
            assert card["trade"]["play"] == d.selected_plan and card["trade"]["lots"] == LOTS[d.selected_plan]
            assert card["option"] == f"{d.option_contract['strike']:g} {d.option_contract['opt']}" and d.option_contract["opt"] == s.side
            assert d.selected_plan == (wanted if wanted in s.plays else 3)
            seen += d.selected_plan == wanted
    assert seen >= 2


def test_list_past_day_and_replay_show_the_same_decision(market):
    cs, run = market
    store = Memory(cs)
    store.records = run["records"]
    taken = [x for x in run["lines"] if x["result"] != "REJECTED"]
    assert len(taken) >= 3 and all(x["plan"] == x["selector"] for x in taken) and all(x["selector"] == WAIT for x in run["lines"] if x["result"] == "REJECTED")
    assert [r["at"] for r in run["records"]] == [x["at"] for x in taken], "every trade is evidence for later ones, and nothing else is"
    x = taken[-1]
    at = dt.datetime.fromisoformat(x["at"])
    there = next(t for t in review(store, "NIFTY", at.date())["trades"] if t["at"] == x["at"])
    again = history.replay(store, "NIFTY", at)
    assert there["trade"]["play"] == there["selector"]["plan"] == again["decision"]["selector"]["plan"] == again["card"]["plan"] == x["plan"]
    assert again["decision"]["selector"]["contract"]["expiry"] == x["expiry"] and there["trade"]["result"] == x["net"]
    assert there["selector"]["evidence"]["trades"] == x["evidence"] == sum(r["known"] <= x["at"] for r in run["records"])


@pytest.mark.skipif(not os.getenv("PIE_TEST_DB_URL"), reason="needs a Postgres database")
def test_evidence_survives_a_restart_and_is_replaced_as_a_whole():
    store, index = Store(os.environ["PIE_TEST_DB_URL"]), "TEST" + uuid.uuid4().hex[:8].upper()
    records = [{**r, "setup_id": str(uuid.uuid4())} for r in past(3)]
    store.replace_option_evidence(index, records[::-1])
    assert Store(os.environ["PIE_TEST_DB_URL"]).option_evidence(index) == records, "oldest first, with the whole contract"
    with pytest.raises(Exception):
        store.replace_option_evidence(index, [{**records[0], "opt": "SPOT"}])
    assert len(store.option_evidence(index)) == 3, "a bad one changes nothing"
    store.replace_option_evidence(index, [])
    assert store.option_evidence(index) == []


def test_the_report_says_what_the_trades_say(market):
    _, run = market
    text = report(run)
    taken = [x for x in run["lines"] if x["result"] != "REJECTED"]
    assert f"the selector's in {len(taken)} of {len(taken)} trades" in text and "WAIT had a trade in 0 cases" in text and "not available" in text
