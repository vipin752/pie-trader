# Market ideas: where they belong and what exists

> Baseline: commit `beda1576f7d29dd048d5017d061a3ef1c0a24d8c`, branch `feature/local-setup-genai-login`. Audit of 20 December 2026. Nothing in the application was changed.

States: **DONE** works, seen in the test. **PARTIAL** works for a part. **MOCK** made-up data. **BROKEN** wrong or never fires. **MISSING** not in the code. **UNVERIFIED** built, needs a live market day or a real broker.

"Trades on it" means the idea can allow, refuse or score a trade today. "Shown" means it is only on a page.

## Direction

| Idea | In the code | Use today | Belongs on | State |
|---|---|---|---|---|
| Month, week, day bias | `context.py:23`: the last finished candle against the one before | Evidence, +15 only when all three agree. Never stops a trade | Market Intelligence, Home | DONE |
| Intraday, actual bias | `dayplan.py:82`: four of five charts | **Must agree**, or no trade | Home | DONE |
| Daily bias against actual bias, side by side | Both exist on one card | Shown, not named so | Market Intelligence | PARTIAL |
| Parent timeframe confirms | A 5-minute entry needs the 3 and 1-minute charts; all need 4 of 5 | Trades on it | Zone & Structure | PARTIAL: a vote, not a parent and child relation |
| Same structure on every chart (fractal) | One rule for 1, 3, 5, 15, 30 minutes, `finder.py:257` | Trades on it | Zone & Structure | DONE in the engine |
| Narrative in words | None | | Market Intelligence | MISSING |

## Structure

| Idea | In the code | Use today | State |
|---|---|---|---|
| Swings | `structure.py:67`: two candles on each side, known two candles later | Trades on it | DONE |
| HH, HL, LH, LL | `liquidity.py:134` | Shown for 15 and 5 minutes | DONE, shown only |
| BOS | `structure.py:91`: a **close** beyond the last swing | Trades on it | DONE |
| CHoCH | Same, against the trend | Trades on it | DONE |
| MSS | `liquidity.py:110`: CHoCH on a candle 1.5 times the usual size | Shown | DONE, shown only |
| Body or wick | Body closes beyond: break. Wick beyond and close back: sweep | Trades on it | DONE |
| IDM, inducement | None | | MISSING |
| A swing that was swept first | It counts as taken, so a later close beyond it is no BOS of that swing (`structure.py:121`) | Trades on it | DONE, worth knowing |

## Zones

| Idea | In the code | Use today | State |
|---|---|---|---|
| Order block | `smc.py:64`, 15 minutes, with a gap after it | Trades on it | DONE on 15 minutes only |
| Refined order block | The next candle that has a gap takes its place, `smc.py:102` | Trades on it | PARTIAL: no smaller chart inside the block |
| Fair value gap | `smc.py:57`; used up when a body closes in it or a wick crosses it | Evidence, +5 | DONE |
| Inverse gap | `liquidity.py:99` | Shown | PARTIAL, P1-2 |
| Breaker | `liquidity.py:99`: closed through | Shown | PARTIAL, P1-2 |
| Mitigation | `liquidity.py:103`: touched and held | Shown | DONE, shown only |
| Rejection block | None. A rejection **candle** with volume is evidence | | MISSING |
| Reclaimed | None | | MISSING |
| Supply and demand zones | The same as order blocks here | | PARTIAL |
| First or later touch | Only the first visit may trade, and for 90 minutes (`finder.py:331`) | Trades on it | PARTIAL: not counted, not stored, not shown |
| Used up, broken | A close through ends a block | Trades on it | DONE; no history is kept |
| Zones of 30 minutes, day, week, month | None | | MISSING |

Zones live in memory and are worked out again from the candles. There is no table of zones.

## Liquidity

| Idea | In the code | Use today | State |
|---|---|---|---|
| Previous day, week, month high and low | `finder.py:168`, `liquidity.py:41` | Room to the target; sweep evidence | DONE |
| Five-day high and low | `finder.py:205` | Trades on it | DONE, not shown |
| Opening range, session highs and lows | `liquidity.py:60` | Shown | DONE, shown only |
| Pools, equal highs and lows | `liquidity.py:75` | Shown | DONE, shown only |
| Sweep for a trade | `finder.py:192`: a 1-minute candle goes through and closes back | Evidence, +15 | DONE |
| Sweep on the map | `liquidity.py:29`: back inside within an hour on 5 minutes | Shown | BROKEN label, P1-1 |
| Internal and external | Not named | | MISSING |

The map and the trade use **two different meanings of a sweep**.

## Place in the range

| Idea | Use today | State |
|---|---|---|
| Premium and discount, `smc.py:136` | Evidence, +5 | DONE; text outside the range misleads, P1-3 |
| OTE 62 to 79% | Shown | DONE, shown only |

## Option side

| Idea | In the code | Use today | State |
|---|---|---|---|
| Option writers' shift in 30 minutes | `options.py:37` | **Must be our way**; not known means no trade | DONE |
| Call wall, put wall, max pain, put to call | `chain.py` | Shown | DONE |
| Delta, gamma, theta, IV | `options.py:50` | Shown on the card | DONE |
| Vega | Worked out, not shown | | PARTIAL |
| Premium must rise with NIFTY | `options.py:200` | **Required** | DONE |
| ITM, ATM, OTM compared | First passing ITM strike; on a quiet day ATM first. OTM never | Trades on it | PARTIAL: no comparison, only the first refusal is kept |
| Expiry matched to the time needed | The nearest. On expiry day, today's only for 1:10, then next week | Trades on it | PARTIAL |
| Seller zone on the premium: touch, absorption, consumption | None | | MISSING |
| Theta against the expected time | Both figures exist, not joined | | MISSING |
| Depth of the order book | Angel One sends it; PIE does not store it | | MISSING |

## Kind of trade

| Idea | State |
|---|---|
| Intraday | DONE |
| BTST | MISSING. Everything is sold at 3:10, and a position of an earlier day is closed at once (`ExitEngine.java:80`) |
| Positional | MISSING |

## Can the code hold two entry methods, A early and B confirmed?

Checked by reading. Nothing was changed.

**Yes for finding and measuring beside today's entries. No for trading both, without changes to rules that are locked.**

| Point | Today | For two methods |
|---|---|---|
| Charts of 1, 3, 5, 15, 30 minutes | All kept in the finder | Ready; can be read without touching it |
| Parent and child timeframes as settings | `FinderConfig` has switches, no relations | A new setting |
| Entry needs four of five charts | Built into `_clear`, `finder.py:402` | Method A would often come before the fourth chart agrees |
| A block is used once | `done`, `finder.py:268` | The first method would take it from the second; each needs its own memory |
| Setup number | Index, side and minute, `finder.py:95` | Two methods in the same minute would get the **same number**. The method must be part of it |
| Stored kind | `kind` inside `setups.detail`; no column | Enough for a study; a column later |
| States of a card | Worked out on the screen from the answer and the clock | Forecast to Closed must be stored |
| Results and evidence | One pool for all setups | Must be kept apart, or one method improves the other's figures |
| One trade for each session, one open position for each index | Python, gateway and Risk Engine | Both methods can be watched together, and only one can be bought |
| Replay | Same finder for past and live | Ready |

Both can therefore run as **watch only** beside the paper test without touching the selector. That is the parked work; see the end of `EXISTING_GAPS_AND_MINOR_CHANGES.md`.
