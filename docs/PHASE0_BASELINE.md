# Phase 0: call flow, baseline tests, defect map

19 December 2026, commit `142decc`. Nothing in the trading or execution code was changed for this. The next phase starts only after the owner's yes.

## 1. Call flow today

```mermaid
flowchart TD
  P[Angel One prices, Java] -->|Kafka| SV[service.py, one-minute candles]
  SV --> F[finder.py: five charts, entry, room for 3, 6, 10]
  F --> B[options.py pick: writers, strike, spread, stop 6 to 10 percent]
  F --> O[plays.py Outcome: all three plans on NIFTY prices]
  O --> DB[(setups: score and outcome, no contract)]
  DB --> S[selector.py]
  B --> S
  S -->|plan 3, 6, 10| K[Kafka pie.trade.plans]
  K --> OM[OrderManager.java: age, live price, spread]
  OM --> RS[RiskEngineClient.size: lots, may change the plan]
  RS --> RE{Risk Engine: allowed?}
  RE -->|no| X[Refused, with the reason]
  RE -->|yes| PT[PaperTradeService: buys at the asking price]
  PT --> EE[ExitEngine every second, PlayBook steps]
  EE --> SQ[SquareOffService: sells at the bid] --> J[(Journal, charges)]
```

Past days take another road:

```mermaid
flowchart TD
  C[Stored NIFTY candles] --> W[history.py _walk]
  W --> F2[finder.py] --> D[pastday.py decide]
  D -->|fixed: 1:10 on expiry day, otherwise 1:3| FO[follow on the option's candles]
  W --> O2[Outcome on NIFTY prices] --> S2[selector.py]
  S2 -->|only shown| PG[Page]
  FO --> PG
```

The two roads share the finder, the strike order and the stop. They do not share the plan, all refusal checks, or the Risk Engine.

## 2. Baseline tests

| Suite | Result |
|---|---|
| Python intelligence | 223 passed, 3 skipped |
| Python analytics | 96 passed |
| Java gateway | 376 run, 0 failed, 3 skipped |
| Java Risk Engine | 27 run, 0 failed |
| Website | 81 passed, types clean |

Exit steps in Python and Java are compared by tests on both sides with `contracts/plays.json`, and agree.

Baseline result, NIFTY, November 2021 to November 2026, 217 normal-day trades with 1:3: 0.00 ±0.19 R. 48 expiry-day trades with 1:10: +0.07 ±0.49 R.

## 3. Defect map

**State on 19 December, evening: D1 to D13 are corrected** (`OPTION_PLAN_SELECTOR_VALIDATION.md`). D14 and D15 were corrected later that day.

"Confirmed" means shown with a number or a line of code, not taken over from the feedback.

| No. | Priority | Defect | Proof | Expected | Phase |
|---|---|---|---|---|---|
| D1 | P0 | The selector learns from NIFTY prices, not from the option | `service.py` 161, `history.py` 41. On the same 265 trades 1:3 makes +0.17 R on NIFTY and +0.07 R on the option; 21% differ by more than half an R | Outcomes from the option's own candles | 1 |
| D2 | P0 | Stored outcomes do not say which option, expiry or lot | `store.outcomes` returns only score and outcome | Full contract with every outcome; without it, no evidence | 1 |
| D3 | P0 | The replay runs a fixed plan and ignores the selector | `pastday.py` 98. With six months of history the selector names 1:6 or 1:10 in 14 of 265 cases, and the replay runs 1:3 | One decision, used everywhere | 2 |
| D4 | P0 | **New:** the replay takes trades that live trading refuses | Live needs the option to have risen since the turn (`options.py` `_check`); the replay does not ask. 70 of 265 trades. On normal days the 165 that live would take: +0.05 ±0.22 R; the 52 it would refuse: -0.16 ±0.36 R | The same checks on both roads | 2 |
| D5 | P0 | **New:** after the selector, Java may change the plan, and the card still names the old one | `RiskEngineClient.size`: scalping makes it 1:3, too little money makes 1:10 a 1:6 | The card shows the recommended and the allowed plan; the replay uses the allowed one | 2 |
| D6 | P1 | **New:** on expiry day live may also buy next week's option with 1:3; the replay looks only at the one that ends today | `options.py` 137 against `pastday.py` `option_charts` | Same choice on both roads | 2 |
| D7 | P1 | The replay does not apply capital, daily and weekly limits | No Risk Engine in `decide` | Say it, and add a limited result beside the free one | 2, 4 |
| D8 | P1 | Usual minutes 61, 101, 108 are fixed, come from all five years with the unseen ones, and count only trades that reached the target | `selector.py` `USUAL_MINUTES` | Chance to reach the target in the time left, from earlier trades only | 3 |
| D9 | P1 | Thirty setups and one range are the only proof; results that belong together count as separate | `selector.advantage` | Separate periods, ranges that allow for days with several setups | 3 |
| D10 | P1 | Whether a plan fits is decided in six places | `finder.py` twice, `selector.py`, `pastday.py`, `options.py`, Java `size` | One calculation in Python; Java keeps the permission | 4 |
| D11 | P1 | Two ways to count charges | `follow` takes one rupee a unit, `history.py` the real estimate. Difference 0.03 R a trade | One model; gross, after charges, after spread | 4 |
| D12 | P1 | A missing option minute is passed over silently | `follow` uses the last price. No case in the 265 trades | Count it and say it | 1 |
| D13 | P2 | When the first strike does not fit, the next deeper one is taken, and the card does not say so | `decide` drops the reason | Show every strike tried | 5 |
| D14 | P1 | **New:** the day's close is the 3:29 candle, but since the closing auction it is another number | 18 December: last candle 25,808.10, official close 25,728.55. It moves the day, week and month candles and "the next opening" | Use the official close | Own small step |
| D15 | P2 | **New:** the page shows "Market closed" from 3:30, while options trade until 3:45 since 7 December | `MarketStatus.java` 18. No trade is touched: everything is sold at 3:10 | Show both times | Own small step |

## 4. Where the feedback and the code differ

- Future data: the selector already sees only setups that had finished. Confirmed by `history._walk`. The fixed minutes (D8) are the exception.
- Double setups: 859 setups in five years, 859 different ones; live and replay count once (`store.outcomes`).
- Charges are not counted twice today: `history.py` takes the one rupee out before it uses the estimate.
- With option prices no bigger plan is better either: 1:6 against 1:3 +0.00 ±0.06 R, 1:10 -0.04 ±0.10 R.

## 5. What this means for the demo on Monday 21 December

The selector may name 1:6 or 1:10 on NIFTY evidence (D1). With the style "scalping" in the trading setup, Java makes every normal-day trade 1:3.

## 6. Friday 18 December, on the real NIFTY minutes

Open 25,709.60, high 25,819.60, low 25,543.30. No setup, so no card.

| Session | What happened | Why no card |
|---|---|---|
| 9:15 to 10:30 | Fell to 25,543; all five charts down until about 9:45, then turned up | For a put, NIFTY had to be below 25,455.90. It never was. From 9:50 the charts did not agree |
| 11:30 to 1:00 | Charts up at first, 25,773 at 11:50 | Yesterday's high was already taken, and there was no pullback yet. From 11:54 the charts did not agree |
| 1:30 to 3:00 | Rose slowly to 25,788 | Charts agreed only briefly; still at the top without a pullback |

The rules missed the rise. From 9:45 to 10:38 NIFTY gained about 115 points while the larger charts still pointed down, and from 10:38 to 11:08 about 85 more
between the sessions. An option price for that day was not available here, so nothing is said about what an option would have made.
