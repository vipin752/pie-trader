# Audit of the three trade plans

Read from the code on 19 December 2026. Exits: `execution/PlayBook.java`, `ExitEngine.java`,
`service/SquareOffService.java`. Measuring the same plans on past prices: `pie_trader/live/plays.py`. Limits: `java/pie-risk-engine`.

## Decided on 19 December 2026

**1:3 plan: 1 lot at 1:2 and 2 lots at 1:3** (before: 2 and 1). Changed in Java and Python together.

On 129 past 1:3 trades, December 2021 to October 2026, both ways earned the same on average (+0.007 R a trade after ₹1 a
unit for charges). It earns more when 1:3 is reached and less when the price turns after 1:2. The difference is within chance.

## The plans

| Condition | State | Where, and what is missing |
|---|---|---|
| 1:1, stop to the buying price, all plans | Implemented, tested | A step without a sale |
| 1:3: 1 lot at 1:2, 2 lots at 1:3 | Implemented, tested | With 6 lots approved, the same shares: 2 and 4 |
| 1:6: 3, 2, 1 lots at 1:3, 1:5, 1:6 | Implemented, tested | |
| 1:10: 3, 5, 1, 1 lots at 1:3, 1:5, 1:8, 1:10 | Implemented, tested | |
| 3-minute close beyond the last higher low or lower high, after half is sold | Implemented, tested | In 1:10 half is sold only at 1:5, because 1:3 sells 3 of 10 |
| Chart closes beyond that level **before** half is sold | Unverified by the owner | It is ignored and not looked at again; the next exit needs a new swing. Past-day measuring does the same |
| 1:10 needs ₹3 lakh, ₹2 lakh on expiry day | Implemented, tested | Risk Engine |
| Expiry day only 1:10 | Implemented, tested | Risk Engine |
| More lots only with an emailed code | Implemented, tested | One approval fits one order |
| Daily loss, trades a day, losses in a row, waiting after a loss | Implemented, tested | Risk Engine |
| Weekly loss limit | Implemented, tested | 5% of the approved amount from Monday to Friday, as in `rules.toml`; never below one day's limit. After it, the next trade is on Monday |
| One trade for each index in a session, and none between sessions | Implemented, tested | Now in the Risk Engine too, so also for orders by hand |

## Which plan is chosen

| Condition | State | Where, and what is missing |
|---|---|---|
| Room up to the next opposing level for 3, 6 or 10 R | Implemented | `finder.py` offers only plans that have room |
| Plan chosen | Implemented | `selector.py`: 1:3, until 30 finished option trades prove a bigger one better |
| Stronger evidence for 1:6 and 1:10 (trend, displacement, writers, volume, time left) | Missing as a rule for each plan | The evidence is found, but does not decide between plans. Steps 3A, 3B and 12 |

## Tests asked for

| Case | State |
|---|---|
| Every target in turn, all three plans | Tested |
| Turn back right after the stop moved to the buying price | Tested |
| Turn back after half was sold | Tested |
| Chart exit before the next target | Tested |
| Target and chart exit at the same moment | Partly: sales happen one at a time, and a manual close at the same moment is tested; this pair is not |
| Partial fills | Missing. Paper always fills in full; a real partial fill would be taken as full |
| Rejected exit order | Partly: tried again each second, the stop does not move, an alarm is sent; no test |
| Exit order without an answer, then sent again | Missing. Needed before any live order |
| Price gaps | Tested |
| Spread | Entry refused above 3%. Exit: not looked at |
| Charges in paper results | Implemented, tested: an estimate, in the journal. The Risk Engine counts losses before charges |
| Slippage in paper results | Missing |
| The same signal twice | Tested: one trade id passes once, and one index holds one position |
| Too little money, expiry day | Tested |
| Approval for more lots | Tested |
