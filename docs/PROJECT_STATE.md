# PIE Trader: project state

Read this first, in every new chat and before every change. If another document
or an old chat says something else, this file wins.

Updated: 20 December 2026. Branch: `feature/local-setup-genai-login`.

## How we work

1. One item at a time, from the list below. Finished, tested and shown before the next one starts.
2. The order of work is the owner's development plan of 20 December 2026, below. New ideas go under **Later**.
3. Nothing that works is changed unless the item needs it, and the owner is told first.
4. A trading rule changes only if the owner says so, or a test on past days shows the new one is better.
5. Ask before a design decision, with one recommendation. No shortcuts, no settings files for what belongs in the database.
6. No update on the day of a demo.
7. Every item ends with: tests pass, this file updated, pushed.

Never: real orders (live stays locked, the gateway stays on PAPER), secrets in the repo or in
chat, the owner's trade history files in the repo, changes to `development` or git history
without the owner's yes.

## Decided, and not open again

**What it is.** Option buying on NIFTY 50 first, with NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY and
SENSEX followed. Our edge is the technical intelligence in Python (SMC/ICT, order blocks, break
of structure, liquidity sweeps, volume spread). Python decides, Java executes, GenAI talks to
users. `docs/WHO_DOES_WHAT.md` has the split.

**When to trade**
- Direction first, as a scalper: four of the five charts (1, 3, 5, 15 and 30 minutes) must point one way. The side can change during the day.
- The day, week and month candles and the opening are confidence only and never stop a trade (owner, 19 December 2026; this replaces "all three must agree" of the same day).
- Price must have cleared the last 15-minute higher high (puts: lower low) of the earlier days.
- Nothing in the first 5 minutes; from 9:20.
- A pullback, then a turn on the 5-minute chart, confirmed on the 3 and 1-minute charts.
- Sessions 9:15 to 10:30, 11:30 to 1:00, 1:30 to 3:00. One trade for each index in a session, also by hand; the Risk Engine checks it.
- Option writers must be moving our way. When it is not known what they do, there is no trade.

**What to buy**
- In the money, at the previous 15-minute higher high (puts: lower low).
- The stop is 6 to 10% of the option price, from the chart.

**How much**

| Approved amount | Lots | Most to lose in a day |
|---|---|---|
| Below ₹1 lakh | 3 | 10% |
| ₹1 lakh to below ₹2 lakh | 3 | 5% |
| From ₹2 lakh | 6, and 10 for a 1:10 play | 5% |

Weekly, Monday to Friday: 5%. Both loss limits count charges (owner, 19 December 2026). Two losses in a row and the 15-minute pause go by the result before charges.

**Which plan.** 1:3, and 1:10 on an expiry day. A bigger plan on a normal day only when finished setups prove that it earns more on the option's own prices; none has so far (`docs/OPTION_PLAN_SELECTOR_VALIDATION.md`).

**When to sell.** At 1:1 the stop moves to the buying price and stays there.

| Play | Lots sold |
|---|---|
| 1:3 | 1 at 1:2, 2 at 1:3 (owner, 19 December 2026) |
| 1:6 | 3 at 1:3, 2 at 1:5, 1 at 1:6 |
| 1:10 | 3 at 1:3, 5 at 1:5, 1 at 1:8, 1 at 1:10 |

In 1:6 and 1:10, once half is sold, a 3-minute NIFTY candle that closes beyond the last higher low
(puts: lower high) sells the rest.

1:10 needs ₹3 lakh, or ₹2 lakh on an expiry day. An expiry day allows only 1:10.
More lots than the plan: never by the system; by hand only after the owner's approval with an emailed code.

**Who sees what**
- Anyone registers with an emailed code. The owner decides on the Admin page who joins, their role, and who may connect a broker while we test.
- The owner's live prices, money and positions are for the owner.
- Everybody sees their own broker history and nobody else's. PIE Trader's results are public only when the owner opens them; first ask a SEBI lawyer.
- Developer and QA: a member's pages and System health, never the owner's money, positions or live prices.
- Others see a real market day at least 30 days old, and live index prices after connecting their own broker.

## The development plan (owner, 20 December 2026)

The trading rules above stay as they are. The tag `baseline-paper-2026-12-19` is the version before this work.

| Sprint | What | State |
|---|---|---|
| 0 | Tag, parked work kept outside the branch | Done |
| 1 | Safety: an ended broker login is noticed, Python answers only with its key, live refused while locked, Paper and Live shown | Done |
| 2 | Trade card board of the week, its statuses and steps | Done. Open: Approve button, closing or part-selling one position by hand |
| 3 | Zones with a life, structure, the market in words, targets in three tiers, strikes side by side | Done as research. Open: past test of each tier |
| 4 | Long liquidity: week, month, quarter, half-year, year | Levels done. Open: comparison of expiries for far targets |
| 5 | Pages and names, an address for each page, Home, Settings, Modules | Done |
| Next | Last entry 2:45, 3:00 or 3:15: test on past days, after charges | Open. Until then 2:45 stays; everything is sold at 3:10 |
| Next | Three market days on paper, then the report | Open |
| Later | Two ways of entry (1 and 5 minutes), only to watch; phases 2 to 6 | Parked or planned |

Nothing goes to `development` before the three paper days and the owner's yes.

## The team's list

In `docs/CHECKPOINTS.md`: the steps, their order, and where we are. `docs/PAPER_TEST.md`: the two weeks of paper trading. `docs/READINESS.md`: security, operation, release. `docs/TRADE_PLAN_AUDIT.md` has the audit of the exit plans.

## What works, and how it was checked

Checked with tests and in a browser against a stand-in for Angel One, unless it says otherwise.

| Part | State |
|---|---|
| Register, emailed code, sign in, authenticator, suspension | Working, also on the owner's PC |
| Admin: people, roles, who may connect a broker | Working |
| Angel One login and live index prices | Working, also on the owner's PC |
| Six months of candles, the day's side, setups | Built. A fault that cut long answers was fixed on 18 December; not yet confirmed on a live market day |
| Option Chain, all five indices, weekly and monthly | Working, opened on the owner's PC |
| New look, market state on every page, honest decision words | Working in the browser test; not yet seen on the owner's PC |
| Both charts, liquidity map, opening outlook, sectors, gamma exposure, journal, capital curve, weekly limit, other indices (watch), PIE Intelligence | Built on 19 December, tested against the stand-in; not yet on the owner's PC or a live day |
| Past trades on both charts with replay, plan selector on option prices (phases 1 to 5 of the correction), evidence states, card in rupees with the Risk Engine's answer | Built on 19 December, tested against the stand-in and real past prices; not yet on the owner's PC or a live day |
| Performance: own broker history, PIE Trader's results (public page closed) | Built on 19 December, tested with the stand-in and two real statements; not yet with Angel One's real answers |
| Official close, options until 3:45, feed watch, emailed alerts, record of every decision, paper test, System health, backup and restore | Built on 19 December, tested with stand-ins; not yet on a live day |
| Home, Trade Cards board, Zone & Structure, targets and strikes, Settings, Modules | Built on 20 December, tested in the browser with real past prices; not yet on the owner's PC or a live day |
| Trade cards, missed cards, past day | Built; not yet seen on a live market day |
| Paper trading from setup to exit | Built; not yet seen on a live market day |
| Approved amount, lots, daily loss, style | Working, in the Java Risk Engine |
| Sharing from the laptop | Working, also on the owner's PC |
| Mirae Asset | Login and prices in Java; used by no page; not tried with a real account |

## Known gaps

- Only **NIFTY** is traded. The other four indices show side and setups, watch only, until each has its own past-day test.
- Other users have no live desk, even with their own broker.
- PIE Intelligence explains from stored facts, in words that follow the owner's profile. The separate GenAI repository is not connected, and no real model was tried yet.
- GIFT NIFTY is not in Angel One's contract list, so there is no value for it.
- News comes from newspaper feeds only; no Twitter, Telegram or WhatsApp.
- Real orders: filled quantity, the broker's order book and lost answers are not built. They come before any live order.
- No server yet: Oracle's free tier in Mumbai has no capacity. The domain is on registry hold.

## Later

Live desk for every broker user, choice between Angel One and Mirae Asset, setups for the other
indices, self-learning, compounding, GenAI code changes by approval, payments and licences.
