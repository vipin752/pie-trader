# Two weeks of paper trading

At least ten market days with real Angel One prices and no real order. Without it nobody decides about live orders, and with it nobody has to.
The page: **Performance, Paper test**, for the owner only. **Save the report** gives the whole report as a file.

## Each market day

1. Start PIE Trader and connect Angel One before **9:10**. At 9:05 an email reminds you if it is not connected.
2. Leave the laptop on, with power and internet, and sleep mode off, until **4:15 pm**. The closing prices come after 4:05.
3. If an email says that the feed or a part is down, look at **System health**.

The test starts by itself with the first day that has live prices. Holidays until then: 25 December 2026. Without a lost day, the tenth session is **Monday 4 January 2027**,
if the NSE trades on 1 January as usual.

## What counts

A session counts when live prices came in at least 356 of its 375 minutes (95%). A day below that stays in the report and does not count.
After a trading rule has changed, press **Count again from today**: results of two rules must not be mixed.

## What is written down

Everything goes to the schema `audit`. The database refuses to change or delete an event.

| What | From |
|---|---|
| Every setup, with the reason when it was not sent | Python, `intelligence` |
| Every plan: bought or refused, and why | Java, `PLAN_OPENED`, `PLAN_REFUSED` |
| Price, spread, limits at the moment of buying | Java, with the event |
| Every sale, with the planned level and the price it got | Java, `SOLD` |
| Charges and result | Journal and Risk Engine |
| Feed lost, back, charts behind, parts silent | `FeedWatch`, `PositionCheck` |

## What is worked out

| Word | Meaning |
|---|---|
| Missed | In the broker's finished candles, but not found live. Known from the next connection on |
| Not confirmed | Found live, but not in the finished candles |
| Calculated result | The same plan on the option's finished candles, after charges |
| Sold below the level | The stop or target less the price it got, for each unit |

## What must never happen

Each is checked against the records, not against what the code believes: a live order; a plan bought twice or two trades at once; a purchase without exactly one yes
of the Risk Engine; a passed limit; different results in journal and Risk Engine; anything held after 3:10 pm; a plan without an answer; a result more than 0.5 R from its calculation.

## The verdict

| Shown | Meaning |
|---|---|
| Running | Fewer than ten sessions |
| Must go on | Ten sessions, but a check failed: repair it and go on |
| Ready for review | Ten sessions and no failed check. The owner and the team read the report |

There is no verdict "ready for live orders". Ten sessions may bring fewer than ten trades. That shows whether the system works as planned. It cannot show that the rules earn money.
