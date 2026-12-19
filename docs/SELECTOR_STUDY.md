# Plan selector and PAT script: what five years of NIFTY show

**The plan figures here are replaced by `OPTION_PLAN_SELECTOR_VALIDATION.md`.** The PAT part still holds.

19 December 2026. NIFTY, 15 November 2021 to 13 November 2026, one-minute index and option prices, one trade a session, the rules of
`PROJECT_STATE.md`. Entry at the next minute's opening price, one rupee a unit for charges. No spread or slippage: they are not in the prices, and
real results would be a little worse. R is the amount risked. "±" is the 95% range. Training 2021 to 2023, checking 2024, unseen 2025 and 2026.

## The three plans on the same trades (217, not on expiry days)

| Plan | Average R | 2021 to 2023 | 2024 | 2025 and 2026 | Last target | First stop | Break-even | Deepest fall |
|---|---|---|---|---|---|---|---|---|
| 1:3 | 0.00 ±0.19 | +0.04 | +0.34 | -0.20 | 19% | 50% | 19% | 21.7 R |
| 1:6 | 0.00 ±0.21 | +0.07 | +0.34 | -0.23 | 4% | 50% | 27% | 23.0 R |
| 1:10 | -0.04 ±0.21 | -0.01 | +0.40 | -0.26 | 2% | 50% | 27% | 26.0 R |

Where there was room: 1:6 earned +0.01 ±0.06 R more than 1:3 (208 trades), 1:10 -0.04 ±0.10 R (197 trades).
On expiry days 1:10 made +0.07 ±0.49 R on 48 trades.

How far the option went before the first stop: 1R in 48% of the trades, 2R 35%, 3R 27%, 5R 13%, 6R 8%, 8R 5%, 10R 4%.
Usual time to get there: 1R 6 minutes, 2R 20, 3R 61, 5R 75, 6R 101, 8R 112, 10R 108.

Session, calls or puts, quiet market, five or four charts, larger trend, opening, sweep, pattern: in none of them did 1:6 or 1:10 beat 1:3 beyond chance.

**So the selector** (`pie_trader/live/selector.py`) takes 1:3, or 1:10 on an expiry day. It takes a bigger plan on a normal day only when the finished
setups in the database prove it: thirty or more, and the 95% range of the gain above zero. Before, it took the plan with the highest average, which was chance.

This does not show that the selector earns more than always taking 1:3: until there is proof, they are the same.

## The owner's chart scripts

"PAT [PieTrader]" is in `pie_trader/live/pat.py` with its own numbers. "Candle Strength (VSA)" was already in `volume.py`. "SMC Structures and FVG" uses
breaks, gaps and Fibonacci levels that the liquidity map already has; it was not measured on its own.

| Use of PAT | Trades | 2021 to 2023 | 2024 to 2026 |
|---|---|---|---|
| Present rules, to compare | 217 | +0.04 | -0.03 |
| PAT gives the side (four of five charts) | 202 | 0.00 | -0.09 |
| Entry at a PAT order block, 5-minute chart | 0 | | |
| **Entry at a PAT order block, 1-minute chart, 15-minute PAT side** | 33 | +0.53 ±0.71 | +0.12 ±0.67 |
| The same, with the present side and level | 24 | +0.54 ±0.80 | +0.44 ±0.87 |
| Entry after a PAT liquidity sweep | 1 to 3 | | |

A five-minute PAT block puts the stop about 98 NIFTY points away: too far for a stop of 6 to 10% of the option's price.

**Decision:** PAT is drawn in the replay and changes no trade. The one-minute order block is the best lead of about twenty that were tried, but with so many
tries and 33 trades it can be luck. Next: watch it without trading until there are enough new trades, then the owner decides.
