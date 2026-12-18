"""The old command line program's rules.toml must not contradict the Java Risk Engine, which decides."""
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).parents[1]
TOML = tomllib.loads((ROOT / "rules.toml").read_text(encoding="utf-8"))
YML = (ROOT / "java/pie-risk-engine/src/main/resources/application.yml").read_text(encoding="utf-8")
JAVA: dict = {k: v == "true" if v in ("true", "false") else float(v) for k, v in re.findall(r"^    ([\w-]+): (true|false|[\d.]+)\b", YML, re.M)}
JAVA["sessions"] = [{"from": a, "to": b} for a, b in re.findall(r'\{ from: "([\d:]+)", to: "([\d:]+)" \}', YML)]


def test_the_two_rule_files_agree():
    risk, behaviour, auto, capital = TOML["risk"], TOML["behaviour"], TOML["auto"], TOML["risk"]["capital"]
    assert capital == JAVA["large-amount-from"] and risk["min_lots"] == JAVA["large-amount-min-lots"] and risk["max_lots"] == JAVA["max-lots"]
    assert risk["max_daily_loss"] == capital * JAVA["daily-loss-pct"] / 100 and risk["max_weekly_loss"] == capital * JAVA["weekly-loss-pct"] / 100
    assert risk["stop_loss_pct"] * 100 == JAVA["max-stop-pct"] and auto["min_rr_to_target"] == JAVA["min-risk-reward"]
    assert behaviour["max_trades_per_day"] == JAVA["max-trades-per-day"] and behaviour["max_consecutive_losses"] == JAVA["max-consecutive-losses"]
    assert behaviour["cooldown_minutes"] == JAVA["cooldown-minutes"] and behaviour["no_expiry_day_entries"] == JAVA["no-expiry-day-entries"]
    assert auto["windows"] == [[s["from"], s["to"]] for s in JAVA["sessions"]]


def test_python_and_java_close_the_day_at_the_same_time():
    from pie_trader.live.plays import DAY_END
    gateway = (ROOT / "backend/pietrader-gateway/src/main/resources/application.properties").read_text(encoding="utf-8")
    assert f"{DAY_END:%H:%M}" == TOML["auto"]["eod_exit"] == TOML["session"]["flat_by"] and f"trading.time.exit={DAY_END:%H:%M}\n" in gateway


def test_charges_are_the_same_numbers_in_java():
    from pie_trader.live import execution_cost as python
    java = (ROOT / "backend/pietrader-gateway/src/main/java/com/pietrader/execution/Charges.java").read_text(encoding="utf-8")
    numbers = {name: float(value) for name, value in re.findall(r"double (\w+) = ([\d.]+);", java)}
    assert len(numbers) == 6 and all(getattr(python, name) == value for name, value in numbers.items())


def test_the_research_limits_and_the_money_for_each_plan_are_the_risk_engines():
    from pie_trader.live import limits, plan_eligibility as plans
    assert (plans.APPROVED_FOR_SIX, plans.APPROVED_FOR_TEN, plans.APPROVED_FOR_TEN_ON_EXPIRY) == (JAVA["large-amount-from"], JAVA["ten-lots-from"], JAVA["ten-lots-from-on-expiry"])
    assert (limits.SMALL_BELOW, limits.SMALL_DAY_PCT, limits.DAY_PCT, limits.WEEK_PCT) == (JAVA["small-amount-below"], JAVA["small-amount-daily-loss-pct"], JAVA["daily-loss-pct"], JAVA["weekly-loss-pct"])
    assert (limits.TRADES_A_DAY, limits.LOSSES_IN_A_ROW, limits.COOLDOWN) == (JAVA["max-trades-per-day"], JAVA["max-consecutive-losses"], JAVA["cooldown-minutes"])
