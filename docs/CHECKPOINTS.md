# Checkpoints

The team's document (Master Specification v1.5, 19 December 2026) cut into steps. One step at a time:
build, test, show, wait for the owner's yes, then commit. A new chat reads `PROJECT_STATE.md` and this
file, and goes on at the step marked **NOW**.

In the document, the newest section wins: 1.5, then 1.4, 1.3, 1.2. Its older numbers (minimum 1:2,
no expiry day, 5% a trade, other session times, moving the stop to +1R at +2R, one position in all)
are history. The rules in `PROJECT_STATE.md` hold.

| # | Step | Done when | Document | State |
|---|---|---|---|---|
| 1 | **New look of all pages**, as in the picture, with the data we have today | Every page at desktop, laptop and phone size; menu scrolls and folds; only wide tables scroll sideways; market state LIVE, STALE, CLOSED or NOT CONNECTED with time; PAPER and live orders OFF always in view; no made-up value | PIE-UX-001 (look), DEF-P2-15, 1.0 section 11 | **Done**, 19 December |
| 2 | **Honest decision words**: WATCH, PREPARE, CANDIDATE, RISK APPROVED, ORDER WORKING, FILLED, and WAIT or REJECTED, each with reasons; "Historical review" when closed or stale; no order by hand then | No page says "Calls only" on old prices; the server refuses, not only the button | PIE-INT-001, 1.5 section 18.3 | Partly: words, states and refusal done; PREPARE and RISK APPROVED need the stored decision of step 4 |
| 3 | **Rules in one place**: `rules.toml` and old words agree with the locked rules; the open rule questions answered | A test fails when two places disagree; every tier, session, exit and expiry rule has a test, with the missing cases of `TRADE_PLAN_AUDIT.md`; one trade a session also for orders by hand | PIE-CAP-003, DEF-P0-05, 1.3 section 3, trade plan order of 19 December | Partly: the decided rules, sessions and exits are in and tested; `rules.toml` (old command line program) and the missing cases of the audit are open |
| 3A | **Full liquidity map (SMC/ICT)**: levels (day, week, month, opening range, sessions), pools, sweep then reclaim or rejection, BOS, CHoCH, MSS, order, breaker and mitigation blocks, FVG and inverse FVG, premium and discount, OTE | Each item has a written rule, a test and no look-ahead; a sweep alone is never an entry; nothing new changes a trade until a past-day test and the owner's yes | 1.5 sections 16, 17; PIE-INT-005 | |
| 3B | **Confidence shown honestly**: every item is AVAILABLE, MISSING, STALE, CONFLICTING, NOT APPLICABLE or INVALID, with value, source, time and timeframe | Score and coverage stand side by side; missing gives no points and its weight goes to nobody; confidence, probability and permission are three things | 1.5 sections 18, 19, 21; PIE-INT-013 | Partly: missing gives no points and coverage is shown; status, source and time of each item are open |
| 4 | **Two charts**: NIFTY and the chosen option side by side, stored with each card | Missing, old or wrong contract on either chart: no trade; card opens both charts as they were | PIE-INT-010, DEF-P0-06 | **NEXT** |
| 5 | **Full trade card**, with targets taken from mapped liquidity next to our 1:3, 1:6 and 1:10 exits: why, why not, what is missing, stop in rupees with charges, lots, risk answer, time left | One card answers what, when, where, why and how | PIE-TRD-001, PIE-UX-001, 1.5 section 20 | |
| 6 | **Trade management**: journal, missed and rejected, results after charges | Paper trade followed from entry to exit on past days and on a live day | PIE-TRD-002, PIE-TRD-004 | |
| 7 | **Capital and risk**: approved, reserved, in use, available; curve and drawdown from real paper trades; weekly limit if the owner wants one | Money is never counted twice; two orders at once cannot use the same money | PIE-CAP-001, 002, 005 | |
| 8 | **Options page**: spread, depth, IV against its own past, gamma exposure marked as a model | Every figure says which strikes and expiry it covers | PIE-INT-008, 012 | |
| 9 | **Market page**: GIFT NIFTY, world markets, sectors, breadth, futures, calendar, holidays | Each value has source and time; "not available" where there is no free and permitted source | PIE-INT-002, 003, 007 | |
| 10 | **Daily contract list** for lot sizes, with a safe answer when it cannot be read | No lot size written in settings | DEF-P1-12 | |
| 11 | **PIE Intelligence (GenAI) page**, read only | It explains a stored card, names its sources, and cannot order or change anything | PIE-AI-001, 002, DEF-P1-09 | |
| 12 | **Research and replay**, then scores and probabilities checked on days the rules never saw | Results with charges, number of trades and range | PIE-INT-013, 014, PIE-QA-001 | |
| 13 | **Roles**: what Developer and QA may open; Admin shows MFA, last login and history | The server refuses, not only the menu | DEF-P0-02 | |
| 14 | Setups for the other four indices, each with its own test | Own proof per index | PIE-CAP-004, DEF-P1-13 | |
| 15 | Server, backup and restore, alerts, full test run | Release list of the document | PIE-OPS-001, PIE-QA-002 | |

Live orders are not a step. They stay locked.

## Already done from the document

Emailed code before login, owner's authenticator, roles on the server, Postgres instead of a file,
broker login stored encrypted, no made-up prices on any page, paper orders through the Risk Engine,
option prices older than 10 seconds refused, spread above 3% refused.

## Answered by the owner on 19 December 2026

| Question | Before | Decided | Built in |
|---|---|---|---|
| Day, week and month bias | The majority decides | All three must agree | Done |
| Open contracts of option writers not known | Refused only on expiry day | No trade on any day, and the reason is shown | Done |
| 1:3 plan | 2 lots at 1:2, 1 at 1:3 | 1 lot at 1:2, 2 at 1:3 | Done |
| Pages for Developer and QA | Same as every user | A user's pages and system health; never the owner's money, positions or live prices | Step 13 |
| Keeping unfinished work safe | | A backup file after each step; commit only on the owner's "final, commit" | Always |

Version 1.5 asks that a trade without known writers is shown for review and never made by itself. The owner's
answer, no trade, is the stricter one and holds.

**Not approved by anyone yet:** the weights of the score, its bands, and the least score for a trade. They
are measured in step 12 and then decided by the owner. Until then the score only ranks.

**Seen while doing step 3:** over five years of past prices, "all three must agree" leaves 47 trades; the majority rule
gave 159. That is about ten a year. The average stays about nothing in both cases. The owner should know this before
changing anything else.

**Open question for the owner:** the weekly loss limit (see `TRADE_PLAN_AUDIT.md`).
