# Validation of the plan selector on option prices

19 December 2026. Replaces the numbers of `SELECTOR_STUDY.md`, which included trades that live trading refuses and charges of one rupee a unit.

**Result**
- The engine now measures every plan on the bought option's own prices, and the plan it names is the plan that runs in the replay, on the page and on the card.
- **No bigger plan is proven better than 1:3**, in no period that has enough trades. So the selector takes 1:3 on normal days and 1:10 on expiry days, as the owner's rules say.
- **No plan is proven to make a profit.** 1:3 earned +0.07 R a trade after charges, likely between -0.14 and +0.29. In the unseen years 2025 and 2026 it was -0.13 R.
- With an assumed loss of half a percent at each purchase and sale, 1:3 falls to -0.05 R.

R is the amount risked in a trade. "Net" is after brokerage and taxes.

## Before and after the correction

| | Before (commit `142decc`) | Now |
|---|---|---|
| Evidence for the selector | NIFTY prices | The bought option's own candles |
| Trades | 265: 217 normal, 48 expiry | 201: 169 normal, 32 expiry. The replay now refuses what live refuses, above all an option that had not risen |
| 1:3 on normal days | Replay: 0.00 ±0.19 R. On NIFTY, where the selector looked: +0.17 R | +0.07 R net, +0.12 R gross |
| 1:10 on expiry days | +0.07 ±0.49 R | +0.14 R, -0.47 to +0.75 |
| 1:6 against 1:3 | +0.03 R on 859 NIFTY setups, range from 0.00 | +0.03 R on 163 option trades, -0.04 to +0.10 |
| 1:10 against 1:3 | +0.05 R, range from 0.00 to 0.10 | -0.04 R on 154 option trades, -0.15 to +0.08 |
| Plan in the replay | Fixed, another one than the selector named in 14 of 265 cases | The selector's in all 201 |
| Charges | One rupee a unit | Brokerage, STT, exchange, SEBI, GST, stamp duty, each order once |
| Time to target | Fixed 61, 101, 108 minutes | Share of earlier trades that got there in the minutes left |

## Method

- NIFTY and option prices of one minute, July 2021 to November 2026, from two public collections. They were not checked against the exchange.
- Entry at the next minute's opening price. Stop from the option's price model, 6 to 10% away, as in live trading.
- A decision sees only trades that had ended before its minute. Test: `test_what_had_not_finished_or_is_broken_does_not_count`.
- Training, validation and unseen years never mix. No rule was chosen because it did better in the unseen years. Two honest limits: the replay now leaves out trades that live refuses, and we knew that these had done worse; and the five-chart rule was chosen on 19 December with all years in view, so 2025 and 2026 are unseen for the **selector**, not for the **entry rule**.
- The second range draws whole weeks again (2,000 times), because trades of one week share its market.
- A missing option minute makes a trade useless as evidence. There was none in these 201.

## What was wrong and what corrects it

| Defect | Cause | Correction | Commit |
|---|---|---|---|
| Evidence from NIFTY prices | Past setups were followed on the index chart | `option_outcomes.py` follows the option's own candles | `bf6e4fe` |
| Outcome without a contract | Only score and result were stored | `Purchase` holds instrument, strike, side, expiry, lot and prices. Without a valid one there is no evidence | `bf6e4fe` |
| Missing minute passed over | The last price was used again | Marked, counted, left out of the evidence | `bf6e4fe` |
| Replay ignored the selector | Plan was fixed by the day | One frozen `TradePlanDecision`, made by one function for live, past days, replay and pages | `0ff1264` |
| Replay took trades live refuses | It never asked whether the option had risen | Same check on both roads | `0ff1264` |
| Card named another plan than the one allowed | Java may make the plan smaller | The card shows the recommended plan and the allowed one | `0ff1264`, `3df547c` |
| Next week's option on expiry days | The replay knew only one expiry | It takes the two nearest, where prices are stored | `0ff1264` |
| Fixed minutes to target | Taken from all years, winners only | Share of earlier trades that got there in the minutes left | `bf3dc52` |
| Thirty setups as the only proof | One range over single trades | At least 30 trades, and two ranges above zero; one of them by whole weeks | `bf3dc52` |
| Plan fit decided in six places | Grown over time | `plan_eligibility.py`. The Risk Engine keeps the permission | `a1b549c` |
| Two ways to count charges | Two old functions | One, the same as in Java; slippage shown apart | `a1b549c` |
| No money limits on past results | The Risk Engine was not part of it | Results at 1, 2 and 3 lakh beside the free ones | `a1b549c` |
| Card silent about refused strikes | The reason was dropped | Every strike tried is kept with its reason | `0ff1264`, `3df547c` |

## Call flow now

```mermaid
flowchart TD
  L[Live prices] --> F[finder.py: setup]
  H[Stored prices] --> F
  F --> O[Strike, writers, stop, option has risen]
  O -->|live or past, same checks| S[selector.py: one frozen decision]
  E[(option_outcomes: finished option trades)] --> S
  S -->|WAIT| N[No trade]
  S -->|live| R{Java Risk Engine}
  R -->|no| X[Refused, with the reason]
  R -->|yes| P[Paper trade] --> Q[Exit engine and journal]
  S -->|past day| P2[Replay on the option's candles]
  P2 --> E
  S --> C[Card, page, PIE Companion]
```

## Results

Prices from 2021-07-13 to 2026-12-17. 540 days had a setup; option prices are stored for 501 of them.

844 setups, 201 traded. Evidence: 201 trades. Left out: 0 missing prices, 0 no valid option, 0 twice.

The plan that ran was the selector's in 201 of 201 trades. WAIT had a trade in 0 cases.

## Why setups were not traded

| Reason | Setups |
|---|---|
| A strike was refused: the stop | 198 |
| A strike was refused: the option has not risen since price turned | 147 |
| Option writers are not moving our way | 131 |
| No option prices are stored for that day | 60 |
| An earlier trade was still open | 35 |
| The option that ends today is only for 1:10, and there is no room for it | 31 |
| This session already had its trade | 20 |
| A strike was refused: its price does not fit the index price | 18 |
| It is not known what option writers are doing, so there is no trade | 3 |

## Normal days: the three plans on the same trades

| Plan | Trades | Won / lost / even | Gross R | Net R | 95% range | 95% range by weeks | Median | Net rupees | Deepest fall, R | Last target reached | First stop | Stop at buying price |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1:3 | 169 | 50 / 98 / 21 | +0.12 | +0.07 | −0.14 to +0.29 | −0.13 to +0.28 | −0.32 | 51,810 | 11.7 | 20% (15% to 27%) | 48% | 28% |
| 1:6 | 169 | 38 / 88 / 43 | +0.14 | +0.10 | −0.13 to +0.34 | −0.12 to +0.33 | −0.31 | 118,773 | 12.8 | 4% (2% to 8%) | 48% | 29% |
| 1:10 | 169 | 38 / 86 / 45 | +0.09 | +0.05 | −0.19 to +0.29 | −0.18 to +0.29 | −0.31 | 98,627 | 13.2 | 1% (0% to 4%) | 48% | 36% |

## Expiry days

| Plan | Trades | Won / lost / even | Gross R | Net R | 95% range | 95% range by weeks | Median | Net rupees | Deepest fall, R | Last target reached | First stop | Stop at buying price |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1:3 | 32 | 11 / 15 / 6 | +0.13 | +0.09 | −0.35 to +0.53 | −0.33 to +0.53 | −0.04 | -1,182 | 4.3 | 16% (7% to 32%) | 41% | 44% |
| 1:6 | 32 | 5 / 15 / 12 | +0.13 | +0.09 | −0.45 to +0.63 | −0.41 to +0.64 | −0.04 | -11,774 | 6.5 | 9% (3% to 24%) | 41% | 44% |
| 1:10 | 32 | 5 / 15 / 12 | +0.18 | +0.14 | −0.47 to +0.75 | −0.41 to +0.75 | −0.04 | -10,445 | 6.5 | 6% (2% to 20%) | 41% | 47% |

## By period, normal days

| Period | Trades | 1:3 | 1:6 | 1:10 | 1:3, 95% range |
|---|---|---|---|---|---|
| Training, 2021 to 2023 | 77 | +0.12 | +0.16 | +0.06 | −0.20 to +0.45 |
| Validation, 2024 | 28 | +0.41 | +0.43 | +0.47 | −0.15 to +0.98 |
| Unseen, 2025 and 2026 | 64 | −0.13 | −0.11 | −0.14 | −0.45 to +0.18 |

## Does a bigger plan earn more than 1:3? Same trades, only those with room

| Plan | Period | Trades | More than 1:3, R | 95% range | Proven |
|---|---|---|---|---|---|
| 1:6 | Training, 2021 to 2023 | 77 | +0.04 | −0.05 to +0.13 | no |
| 1:6 | Validation, 2024 | 26 | – | – | too few |
| 1:6 | Unseen, 2025 and 2026 | 60 | +0.02 | −0.08 to +0.13 | no |
| 1:6 | All | 163 | +0.03 | −0.04 to +0.10 | no |
| 1:10 | Training, 2021 to 2023 | 73 | −0.07 | −0.24 to +0.11 | no |
| 1:10 | Validation, 2024 | 26 | – | – | too few |
| 1:10 | Unseen, 2025 and 2026 | 55 | −0.04 | −0.21 to +0.13 | no |
| 1:10 | All | 154 | −0.04 | −0.15 to +0.08 | no |

## By market, normal days

| Group | Trades | 1:3 | 1:6 | 1:10 | 1:3, 95% range |
|---|---|---|---|---|---|
| IV below 10% | 23 | +0.04 | +0.06 | −0.05 | −0.55 to +0.64 |
| IV 10 to 16% | 81 | +0.12 | +0.18 | +0.15 | −0.20 to +0.43 |
| IV 16% and more | 65 | +0.03 | +0.01 | −0.04 | −0.30 to +0.37 |
| Quiet market | 38 | −0.03 | −0.01 | −0.10 | −0.48 to +0.42 |
| Normal movement | 131 | +0.11 | +0.13 | +0.09 | −0.14 to +0.35 |
| 9:15 to 10:30 | 92 | +0.18 | +0.21 | +0.12 | −0.12 to +0.48 |
| 11:30 to 1:00 | 35 | −0.15 | −0.13 | −0.12 | −0.61 to +0.30 |
| 1:30 to 3:00 | 42 | +0.03 | +0.07 | +0.04 | −0.37 to +0.43 |
| Calls | 100 | +0.01 | +0.03 | −0.01 | −0.27 to +0.28 |
| Puts | 69 | +0.17 | +0.21 | +0.14 | −0.17 to +0.51 |

## Time to the last target, normal days

| Plan | Trades with room | Reached | Minutes: first quarter, middle, third quarter | First stop first | Buying price first | Chart exit first | Day's end first |
|---|---|---|---|---|---|---|---|
| 1:3 | 169 | 34 | 18, 54, 115 | 48% | 28% | 0% | 4% |
| 1:6 | 163 | 6 | 24, 48, 102 | 48% | 29% | 14% | 6% |
| 1:10 | 154 | 2 | 52, 90, 128 | 47% | 37% | 5% | 10% |

Best point before the first stop, on average 2.31 R, worst -1.03 R.

| Went to | Share of trades | Middle time, minutes |
|---|---|---|
| 1 R | 50% | 8 |
| 2 R | 36% | 23 |
| 3 R | 27% | 71 |
| 5 R | 12% | 87 |
| 6 R | 8% | 110 |
| 8 R | 5% | 151 |
| 10 R | 4% | 169 |

## Costs

Spread is not in the stored prices, so it is not in any figure above. The last columns are assumptions: what is left if each purchase costs that much more and each sale brings that much less.

| Plan, normal days | Gross R | Net of brokerage and taxes | Spread | Assumed 0.25% a side | Assumed 0.5% a side | Assumed 1.0% a side |
|---|---|---|---|---|---|---|
| 1:3 | +0.12 | +0.07 | not available | +0.01 | −0.05 | −0.17 |
| 1:6 | +0.14 | +0.10 | not available | +0.04 | −0.02 | −0.14 |
| 1:10 | +0.09 | +0.05 | not available | −0.01 | −0.07 | −0.20 |

## With the Risk Engine's limits

| Approved | Lots for 1:3 | Traded | Left out | Net rupees | Deepest fall, rupees |
|---|---|---|---|---|---|
| 100,000 | 3 | 143 | 58 | 37,348 | 42,352 |
| 200,000 | 6 | 155 | 46 | 160,127 | 91,921 |
| 300,000 | 6 | 187 | 14 | 161,920 | 117,945 |

With ₹1 lakh the deepest fall was ₹42,352, so 42% of the money, although every limit was kept.

## Tests

| Suite | Before | Now |
|---|---|---|
| Python intelligence | 223 passed | 263 passed, 3 skipped |
| Python analytics | 96 passed | 96 passed |
| Java gateway | 376 run, 0 failed, 3 skipped | 377 run, 0 failed, 3 skipped |
| Java Risk Engine | 27 passed | 27 passed (29 with the two tests for charges) |
| Website | 81 passed | 81 passed, types clean |

| Required group | Where |
|---|---|
| A. Schedules | `test_option_outcomes.py`, `contracts/plays.json` on the Python and the Java side |
| B. Contract | `test_option_outcomes.py` |
| C. Selector, replay, card | `test_plan_decision.py`, `test_plan_eligibility.py`, `CardServiceTest`, Risk Engine tests |
| D. Statistics | `test_plan_decision.py`, `test_evidence.py` |
| E. Time to target | `test_evidence.py` |
| F. Costs | `test_option_outcomes.py`, `test_evidence.py`, `test_history.py` |
| G. Everything | The table above. Tests of the old index-based selector were replaced, because that code is gone |

The whole application was also run in a browser with stand-in brokers and real past prices: every page opens, history, replay and card agree, and a member
gets no owner data. **Not yet tested: a live market day, and the owner's PC.**

## Files

New: `option_outcomes.py`, `evidence.py`, `plan_eligibility.py`, `limits.py`, `plan_report.py` in `pie_trader/live`, and four test files.
Changed: `selector.py`, `pastday.py`, `history.py`, `service.py`, `finder.py`, `options.py`, `plays.py`, `store.py`, `schema.sql`,
`analytics/chart_intelligence.py`, and on the website `Decision.tsx`, `PlayCards.tsx`, `TradeHistory.tsx`, `pieApiClient.ts`, `companion.ts`.

## Rules unchanged

In the five phases (`142decc` to `3df547c`) no line changed in the Risk Engine, the gateway's own code, `rules.toml` or the settings; only a test was added in Java.
Schedules, lots, buying price at 1:1, 3-minute exit, money limits and sessions are as they were. Live orders stay off.

## What cannot be said

- Spread and slippage: the stored prices have no buy and sell price. Nothing was made up; the last cost columns are assumptions.
- India VIX is not in the stored years. The groups by volatility use the volatility inside the option's own price. The border of 16% is the owner's, the one of 10% only describes.
- On expiry days live may also buy next week's option. The stored years hold only the nearest one.
- Partial fills are not modelled.
- 28 trades in 2024 are too few for a verdict of their own.
- The loss limits count charges of finished trades since 19 December 2026 (the owner's decision), in the Risk Engine and in "With the Risk Engine's limits". The
  charges of a trade that is still open are not in its risk, so the last trade can pass the limit by its own charges, about ₹60 to ₹200.

## Make it again

```
docker exec pietrader-analytics python -m pie_trader.live.plan_report
```

It uses the prices in your own database. With the few months that Angel One gives it will have fewer trades than here.

A separate calculation on the raw files gave the same result for all 603 plan results (201 trades, three plans), at most 0.50 rupees apart.
