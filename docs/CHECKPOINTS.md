# Checkpoints

The order of 19 December 2026 ("Final development instructions") is the list of work. P0 comes first. One item at a time:
build, test, show, then commit. A new chat reads `PROJECT_STATE.md` and this file.

**DONE**: built and tested. **PARTIAL**: built, but not complete or not proven enough. **PENDING**: not built.
Built and tested is not the same as seen on a live market day. Where only a live day can prove it, the item stays PARTIAL.

Tests named here are in `tests` (Python), `backend/pietrader-gateway/src/test` (gateway), `java/pie-risk-engine/src/test` (Risk Engine)
and `ui/tests` (website). The numbers of the last full run are in `READINESS.md`.

## 20 December 2026: after the audit

Built: the P0 safety package, the trade card board, zones and structure, three targets and strikes on a card, Home, Settings, Modules, page addresses.
Checked: all test suites, and a walk in the browser as owner and as member on three screen sizes. Not checked: a live market day.
The demo: `docs/DEMO_WALKTHROUGH.md`. The order of work: `docs/PROJECT_STATE.md`.

## P0

| Task | Status | What is built, and where | Test evidence | Accepted when | Needs | Open |
|---|---|---|---|---|---|---|
| **P0-1** Real Angel One data, live validation | PARTIAL | Login, live prices, six months of candles, option chain (`broker/angel`) | `AngelFeedTest`, `AngelWatchTest`; login, prices and chain seen on the owner's PC | One whole live day with at least 356 of 375 minutes and no failed check | A market day, the owner's login before 9:10 | No live day yet. First: 21 December |
| **P0-2** Official closing price | PARTIAL | Angel One's day candles give it after 4:05 pm; kept in `intelligence.official_close`; used for day, week, month and the opening outlook (`AngelHistoryService.sendCloses`, `context.py`, `store.py`) | `test_market_day.py`, `AngelFeedTest` | The stored close equals the NSE's on three days | P0-1 | Not compared with a real answer of Angel One yet |
| **P0-3** Option session to 3:45 | DONE | State "Index closed, options until 3:45" (`MarketStatus`), page and texts. Trading rules unchanged: everything is sold at 3:10 | `MarketStatusTest` | 3:30 to 3:45 shows this state, and no purchase is possible | | |
| **P0-4** Fresh data, missing messages, recovery | PARTIAL | `FeedWatch`: a feed silent for a minute is told and opened again every minute; missing minutes are read and filled; charts behind the prices are told; live minutes and gaps are counted | `FeedWatchTest` (6), `test_market_day.py` (filled minutes make no late trade) | A real loss of internet is told within two minutes and its gap is filled | P0-1 | Not tried with the real feed |
| **P0-5** Execution lifecycle | DONE for paper | One purchase and one sale at a time, steps saved, refused sales tried again, restart goes on. New: the checks of stops no longer share one thread with slow jobs (pool of 8); `PositionCheck` compares positions with the Risk Engine every minute | `FullPipelineTest` (33), `PositionCheckTest` (7) | Every paper trade has purchase, steps, sale, charges and one result | | Live orders need their own work (P0-6, P0-8) |
| **P0-6** Partial fills | PENDING | The price feed does not say how many units wait at a price in what we store. A made-up partial fill would be worse than none, so paper fills are whole | | Paper: size at the bid and ask is stored and used. Live: filled quantity read from the order book | Depth from Angel One; live orders | |
| **P0-7** Reconciliation, no duplicates | DONE for paper | A plan number is accepted once (`RiskEngineService`), one position per index, one trade per session, unique paper order numbers, `PositionCheck` | `RiskEngineIT` (25), `PositionCheckTest`, check "No trade was opened twice" in the paper test | No duplicate in ten sessions | | Live: compare with the broker's order book before live orders |
| **P0-8** Lost answers and retries | PARTIAL | Risk Engine: a lost yes is freed, a result is repeated until it is accepted, also after a restart. Broker login and candles are tried again | `FullPipelineTest`, `PositionCheckTest` | No lost answer leaves money kept or a trade unknown | | A lost answer to a **live** order: not built. Live orders are locked, and this must come before them |
| **P0-9** Capital reservation | DONE | Money and risk are kept from the yes until the result; row lock against two orders at once; "In use" and "Free" on the page; money kept for nothing is freed and recorded | `RiskEngineIT` (`orders_at_the_same_moment...`, `an_open_trade_keeps_its_money...`), `DeskServiceTest` | Used money never passes the approved amount | | After a part is sold its money stays kept until the end: careful on purpose |
| **P0-10** Risk of correlated indices | PARTIAL | The risk of all open trades is added up as if all indices fell together, against one daily and weekly limit | `RiskEngineIT` (`open_trades_and_losses_share_one_daily_limit_across_indices`) | A written rule for two indices at once, approved by the owner | Other indices being traded | Only NIFTY is traded, so it has no effect today |
| **P0-11** Shared daily and weekly limits | DONE | Java Risk Engine, after charges, over all indices, also by hand | `RiskEngineIT` (`a_lost_week_ends_on_monday`, `the_loss_limits_count_charges`), `test_rules_agree.py` | Kept at every purchase of the paper test | | |
| **P0-12** Owner login, Developer and QA | DONE | Keycloak with authenticator. Developer and QA see a member's pages and **System health**; the server refuses everything else | `SecurityConfigTest` (every route), `HEALTH-1`, `PEOPLE-1` to `4`, privacy run in the browser | A Developer gets 403 on money, positions, prices and events | | Admin does not show the last login yet |
| **P0-13** Server, backup, restore, monitoring, alerts | PARTIAL | `scripts/backup.sh` (daily with `start.sh`, 14 days), `scripts/restore.sh` (test or bring back), emailed alerts, System health page, server files in `deploy/server` | `alerts.test.ts`; backup, test, in-use refusal, bringing back and a damaged file tried on PostgreSQL 16 | Runs on a server; a backup is brought back there; an alert arrives when the server is off | A server (the owner) | No server. While the laptop is off, nobody is alerted |
| **P0-14** Security, session recovery | PARTIAL | `READINESS.md`, part 1. Fixed today: any member could ask for the owner's trade card; databases were open to the Wi-Fi | `SecurityConfigTest`, `BROKER-2`, `LOGIN-1` to `9`, `SESSION-1`, privacy run | A review by somebody who did not build it | A reviewer | See `READINESS.md` |
| **P0-T** Two weeks of paper trading | PARTIAL | Record that can only grow (`audit` schema), page Performance, Paper test, report as a file: `PAPER_TEST.md` | `PaperTestTest` (8) | Ten full sessions, no failed check, then the owner reads the report | P0-1 | 0 of 10 sessions |

## Phase 1: market intelligence

| Task | Status | What is built | Evidence | Accepted when | Needs, open |
|---|---|---|---|---|---|
| **1.1** GIFT NIFTY | PENDING | Not in Angel One's contract list | | A permitted source with its time | A data licence (owner) |
| **1.2** World markets | PARTIAL | Crude oil, gold, dollar, sectors, 50 big shares (`MarketWide`) | `MarketWideTest` | Each value with source and time | A permitted source for foreign indices |
| **1.3** Calendar and holidays | PARTIAL | Holidays of 2026 and 26 January 2027 (`audit.holiday`), used by the feed watch, the paper test and broker history | `PaperTestTest`, `BrokerHistoryTest` | The NSE list of 2027 is in, and an events calendar | The NSE had not published 2027 yet. No events calendar |
| **1.4** Option depth | PENDING | | | Size at bid and ask with time | Storage from live days |
| **1.5** IV against its own past | PENDING | IV of now is shown | | At least 60 stored days for each tenor | Days of storage |
| **1.6** Other strikes side by side | PARTIAL | The card says which strikes were tried and why not | `test_plan_decision.py` | A table of three strikes with cost, delta and stop | |
| **1.7** Market regime | PARTIAL | VIX mood and trend of five charts, shown only | `SMC_STUDY.md` | Shown to separate good from bad days on unseen years | |
| **1.8** Futures | PENDING | | | Price and open interest of the near future | |
| **1.9** Timeframe research | PARTIAL | Compared sides from 15, 15 and 30, and four of five charts (below) | Table below | Decision on unseen years | No variant is better than zero beyond chance |

## Phase 2: SMC and ICT

| Task | Status | What is built | Evidence | Open |
|---|---|---|---|---|
| **2.1** Inducement | PENDING | | | A written rule first |
| **2.2** Order block, FVG, OTE checked | DONE | Map, and each measured alone on past days | `SMC_STUDY.md`, `test_liquidity.py` | None is a reason for a trade by itself |
| **2.3** Sweep and displacement | PARTIAL | Sweep measured; it loses | `SMC_STUDY.md` | Displacement alone is not measured |
| **2.4** Not proven means information only | DONE | No SMC event opens a trade | `test_rules_agree.py`, finder tests | |

## Phase 3: five indices

| Task | Status | What is built | Open |
|---|---|---|---|
| **3.1** Own past-day test for each index | PARTIAL | NIFTY done | BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX need their past option prices |
| **3.2** Regimes and correlation | PENDING | | |
| **3.3** Only NIFTY is traded | DONE | Python sends no plan for the others; shown as "watch only". The owner can still place a paper order by hand on them | |

## Phase 4: research and probability

| Task | Status | What is built | Evidence | Open |
|---|---|---|---|---|
| **4.1** 1:3, 1:6, 1:10 | DONE | On real option prices, unseen years apart. A bigger plan is not better | `OPTION_PLAN_SELECTOR_VALIDATION.md` | |
| **4.2** Probability on unseen days | PARTIAL | Ranges with each figure | Same | The score does not separate good from bad trades |
| **4.3** Past against forward paper | PARTIAL | The paper test sets each trade beside its calculation | `PaperTestTest` | Needs the ten sessions |
| **4.4** Spread, slippage, charges | PARTIAL | Charges exact; spread and slippage are recorded at each paper order | `PaperTestTest` | Real figures from live days |
| **4.5** PAT one-minute stays watch only | DONE | Study only | `SELECTOR_STUDY.md` | |

## Phase 5: risk and capital

| Task | Status | Open |
|---|---|---|
| **5.1** Reservation | DONE, see P0-9 | |
| **5.2** Correlated indices | PARTIAL, see P0-10 | Owner's rule |
| **5.3** One Risk Engine in Java | DONE | |
| **5.4** Python and Java agree | DONE: `contracts/plays.json`, charges and rules tested on both sides | |
| **5.5** Stop, target, expiry, weekly limit | DONE: `TRADE_PLAN_AUDIT.md`, `RiskEngineIT`, `FullPipelineTest` | |

## Phase 6: GenAI

| Task | Status | Open |
|---|---|---|
| **6.1** Real local model | PENDING: built for Ollama, tested with a stand-in only | Ollama on the owner's PC |
| **6.2** Memory | PENDING: only the profile changes the words | What may be kept needs the owner's decision |
| **6.3** Source of every fact | PARTIAL: names the facts used; an answer with other figures is thrown away (`companion.test.ts`) | Source for each sentence |
| **6.4** Cannot order | DONE: it has no order call and no permission | |
| **6.5** Apart from the Risk Engine | DONE | |

## Phase 7: platform

| Task | Status | Open |
|---|---|---|
| **7.1** Developer and QA pages | DONE: System health | |
| **7.2** Unused server routes | PARTIAL: 12 removed today | `/api/desk/*`, the old sample desk of each user; no page uses it, about 35 checks in the tests do |
| **7.3** Where data comes from | PARTIAL: every evidence item has source and time | Same for every figure on Market Intel |
| **7.4** Legal review | PENDING | A SEBI lawyer (owner). The public page stays closed |
| **7.5** Monitoring, backup | PARTIAL, see P0-13 | Server |
| **7.6** Documents | DONE with each step | |

**Next:** Monday's live day (P0-1, 2, 4), then P0-6 and 1.4, 1.5 together, because all three need the depth to be stored.

# Before this list

In the team's document (Master Specification v1.5, 19 December 2026), the newest section wins: 1.5, then 1.4, 1.3, 1.2. Its older numbers (minimum 1:2,
no expiry day, 5% a trade, other session times, moving the stop to +1R at +2R, one position in all)
are history. The rules in `PROJECT_STATE.md` hold.

## The fifteen steps until 19 December

The "State" column is of that morning; the tables above are newer.

| # | Step | Done when | Document | State |
|---|---|---|---|---|
| 1 | **New look of all pages**, as in the picture, with the data we have today | Every page at desktop, laptop and phone size; menu scrolls and folds; only wide tables scroll sideways; market state LIVE, STALE, CLOSED or NOT CONNECTED with time; PAPER and live orders OFF always in view; no made-up value | PIE-UX-001 (look), DEF-P2-15, 1.0 section 11 | **Done**, 19 December |
| 2 | **Honest decision words**: WATCH, PREPARE, CANDIDATE, RISK APPROVED, ORDER WORKING, FILLED, and WAIT or REJECTED, each with reasons; "Historical review" when closed or stale; no order by hand then | No page says "Calls only" on old prices; the server refuses, not only the button | PIE-INT-001, 1.5 section 18.3 | Partly: words, states and refusal done; PREPARE and RISK APPROVED need the stored decision of step 4 |
| 3 | **Rules in one place**: `rules.toml` and old words agree with the locked rules; the open rule questions answered | A test fails when two places disagree; every tier, session, exit and expiry rule has a test, with the missing cases of `TRADE_PLAN_AUDIT.md`; one trade a session also for orders by hand | PIE-CAP-003, DEF-P0-05, 1.3 section 3, trade plan order of 19 December | **Done**: `rules.toml` serves only the old command line program, has the same numbers as the Risk Engine, and `tests/test_rules_agree.py` fails when they differ |
| 3A | **Full liquidity map (SMC/ICT)**: levels (day, week, month, opening range, sessions), pools, sweep then reclaim or rejection, BOS, CHoCH, MSS, order, breaker and mitigation blocks, FVG and inverse FVG, premium and discount, OTE | Each item has a written rule, a test and no look-ahead; a sweep alone is never an entry; nothing new changes a trade until a past-day test and the owner's yes | 1.5 sections 16, 17; PIE-INT-005 | **Done** as an explanation, and measured on past days: `docs/SMC_STUDY.md`. No SMC event alone is a reason for a trade |
| 3B | **Confidence shown honestly**: every item is AVAILABLE, MISSING, STALE, CONFLICTING, NOT APPLICABLE or INVALID, with value, source, time and timeframe | Score and coverage stand side by side; missing gives no points and its weight goes to nobody; confidence, probability and permission are three things | 1.5 sections 18, 19, 21; PIE-INT-013 | **Done**: every item has its state, source, time and chart. INVALID is not used yet: nothing produces it |
| 4 | **Two charts**: NIFTY and the chosen option side by side, stored with each card | Missing, old or wrong contract on either chart: no trade; card opens both charts as they were | PIE-INT-010, DEF-P0-06 | **Built**: charts as they were when the card was found, checks for age, time and contract, never another contract. The rules for a trade did not change |
| 5 | **Full trade card**, with targets taken from mapped liquidity next to our 1:3, 1:6 and 1:10 exits: why, why not, what is missing, stop in rupees with charges, lots, risk answer, time left | One card answers what, when, where, why and how | PIE-TRD-001, PIE-UX-001, 1.5 section 20 | **Done**, except targets from mapped liquidity: lots, rupees, charges, spread, net reward, the Risk Engine's answer before buying (`/api/risk/preview`), plan choice with reasons |
| 6 | **Trade management**: journal, missed and rejected, results after charges | Paper trade followed from entry to exit on past days and on a live day | PIE-TRD-002, PIE-TRD-004 | Partly: journal with charges, purchase at the asking price and sale at the bid, refused sales tried again, target and chart at one moment sell once, each with a test. Open: partial fills (the feed has no quantity at each price) |
| 7 | **Capital and risk**: approved, reserved, in use, available; curve and drawdown from real paper trades; weekly limit if the owner wants one | Money is never counted twice; two orders at once cannot use the same money | PIE-CAP-001, 002, 005 | Partly: curve, largest fall, figures after charges, weekly limit. Open: reserved and in-use money on the page |
| 8 | **Options page**: spread, depth, IV against its own past, gamma exposure marked as a model | Every figure says which strikes and expiry it covers | PIE-INT-008, 012 | Partly: gamma exposure as a model. Open: depth, IV against its own past (needs stored days) |
| 9 | **Market page**: GIFT NIFTY, world markets, sectors, breadth, futures, calendar, holidays | Each value has source and time; "not available" where there is no free and permitted source | PIE-INT-002, 003, 007 | Partly: sectors, 50 big shares, crude oil, gold, dollar, opening outlook. GIFT NIFTY is not in Angel One's list. Open: other world markets, futures, calendar, holidays |
| 10 | **Daily contract list** for lot sizes, with a safe answer when it cannot be read | No lot size written in settings | DEF-P1-12 | |
| 11 | **PIE Intelligence (GenAI) page**, read only | It explains a stored card, names its sources, and cannot order or change anything | PIE-AI-001, 002, DEF-P1-09 | Partly: explains plan, evidence, past results, limits, map and opening; length and terms follow the profile; a model only with Ollama on the owner's computer. Open: tried with a real model; the separate GenAI repository is not used |
| 12 | **Research and replay**, then scores and probabilities checked on days the rules never saw | Results with charges, number of trades and range | PIE-INT-013, 014, PIE-QA-001 | Partly: past trades on both charts with replay, filters, best and worst point, charges; plans on option prices (`OPTION_PLAN_SELECTOR_VALIDATION.md`) and PAT (`SELECTOR_STUDY.md`) measured on unseen years. Open: real spread, score calibration, official close (D14), market hours to 3:45 (D15) |
| 13 | **Roles**: what Developer and QA may open; Admin shows MFA, last login and history | The server refuses, not only the menu | DEF-P0-02 | |
| 14 | Setups for the other four indices, each with its own test | Own proof per index | PIE-CAP-004, DEF-P1-13 | Partly: side and setups of all four are shown, watch only. Open: past-day test per index, then the owner's yes |
| 15 | Server, backup and restore, alerts, full test run | Release list of the document | PIE-OPS-001, PIE-QA-002 | |

Live orders are not a step. They stay locked.

## Already done from the document

Emailed code before login, owner's authenticator, roles on the server, Postgres instead of a file,
broker login stored encrypted, no made-up prices on any page, paper orders through the Risk Engine,
option prices older than 10 seconds refused, spread above 3% refused.

## Answered by the owner on 19 December 2026

| Question | Before | Decided | Built in |
|---|---|---|---|
| Day, week and month bias | All three must agree | Confidence only. Four of the five charts (1, 3, 5, 15, 30 minutes) give the side | Done |
| Open contracts of option writers not known | Refused only on expiry day | No trade on any day, and the reason is shown | Done |
| 1:3 plan | 2 lots at 1:2, 1 at 1:3 | 1 lot at 1:2, 2 at 1:3 | Done |
| Pages for Developer and QA | Same as every user | A user's pages and system health; never the owner's money, positions or live prices | Step 13 |
| Keeping unfinished work safe | | A backup file after each step; commit only on the owner's "final, commit" | Always |

Version 1.5 asks that a trade without known writers is shown for review and never made by itself. The owner's
answer, no trade, is the stricter one and holds.

**Not approved by anyone yet:** the weights of the score, its bands, and the least score for a trade. They
are measured in step 12 and then decided by the owner. Until then the score only ranks.

**Measured for the new side,** NIFTY, November 2021 to December 2026, normal days, 1:3 plan, real option prices, before charges.
Average in R, the amount risked in a trade.

| Who gives the side | Trades | 2021 to 2023 | 2024 to 2026 |
|---|---|---|---|
| Day, week and month all agree, opening fits | 41 | +0.08 | +0.09 |
| **Four of five charts (built)** | 217 | +0.04 | -0.03 |
| 15-minute chart alone | 210 | 0.00 | -0.04 |
| 15 and 30-minute charts | 198 | -0.03 | -0.06 |
| Liquidity sweep, then a 5-minute turn | 7 | -0.86 | -1.05 |

No row is different from zero beyond chance. With the built rule 29% of the trades win; a win is 1.95 R and a loss 0.80 R on average, so
29% is also the break-even. The score, the larger trend and the opening did not separate good trades from bad ones.
With 3 lots on 2 lakh and the daily and weekly limits: worst month -17,562 rupees, deepest fall over several months -64,375 rupees.

The weekly loss limit is 5% of the approved amount, as `rules.toml` had it, and never below one day's limit. With ₹2 lakh one full
losing day ends the week. The owner confirmed it on 19 December 2026. To change it: `weekly-loss-pct` in the Risk Engine's `application.yml`. Both loss limits count
charges since that day. A loss in a row and the pause after a loss go by the result before charges, so a trade stopped at its buying price is no loss there.

**Next opening after an up or a down close,** 1,368 NIFTY days from June 2021 to December 2026: after an up close the next day opened
higher 66% of the time, after a down close 56%. From its opening it rose 47% and 50% of the time. It is shown and never used for a trade.

**A small open above the last close** (0.05 to 0.20%, as GIFT NIFTY pointed to for 21 December 2026): of 243 such days, 46% closed above their opening; after a
weekend 55% of 51. Too close to half to choose calls by it. It is confidence, never a side.

**Premium decay,** strike about 100 points in the money, NIFTY moving at most 10 points in the hour, median change of the option price in that hour:
expiry day -2.5%, one day before -1.7%, two days -1.4%, three to five days about -1.2%, six days -1.0%.

**The team's list of 19 December, night** ("Final pending work"): its phases 1 to 7 map to steps 3B, 4, 5 and 12 here. Done: five-chart check, history and
replay on both charts, selector with its study, card, evidence states. Also done: SMC/ICT measured on past
days (phase 8), spread and refused exits (9, without partial fills), `rules.toml` (11). Next: option depth and IV history (10), then roles, server,
backup and alerts (12).

**30-minute chart:** it takes part in every decision. It is built from one-minute prices; its candle from 3:15 is 15 minutes long and closes with the next
morning. A chart that is more than one candle behind has no say. Test: `test_all_five_charts_take_part_and_one_with_missing_candles_has_no_say`.

**Broker history and public results** (feedback of 19 December, morning): done in one step: own broker history (Angel One's API for today, statements for the
past), matching by order number, public results page (closed), consent. `docs/BROKER_HISTORY_INTEGRATION.md`, `docs/PUBLIC_PERFORMANCE_TRANSPARENCY.md`. Open: a live day
with Angel One's real answers, order numbers of PIE Trader's own sales before live orders, encryption of the server's disk.
