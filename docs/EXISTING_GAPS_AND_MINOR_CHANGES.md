# What is wrong, what is missing, and what I would change

> Baseline: commit `beda1576f7d29dd048d5017d061a3ef1c0a24d8c`, branch `feature/local-setup-genai-login`. Audit of 20 December 2026. Nothing in the application was changed. Every change below waits for the owner's yes.

**P0**: wrong or unsafe, decide first. **P1**: misleading or incomplete. **Cosmetic**: looks only.

## P0

### P0-1. "Connected" stays on after the broker has ended the login

- **What happens:** Java keeps the login until it is restarted and never marks it as ended. Angel One ends logins at night. If the gateway runs through the night, next morning the chip, the desk and the Brokers page say "Connected", **there is no Connect button**, and the 9:05 reminder email does not come. The first warning is at 9:17.
- **Proof:** in the test the broker was switched off. Status still answered "connected", and no page had the button. Pictures `DEFECT-desk-after-login-ended` and `DEFECT-brokers-after-login-ended`. Code: `DeskService.java:76`, `MarketStatus.java:46`, `AngelOnePanel.tsx:94`. How the real Angel One answers an ended login was not seen.
- **Until it is changed:** every morning, stop the gateway in IntelliJ and start it again, then connect Angel One.
- **Change:** when Angel One says the login is not valid, mark it as ended; and always offer "Connect again".
- **Could affect:** the connection state on every page. No trading rule.

![Desk after the login ended: no Connect button](audit/screens/DEFECT-desk-after-login-ended.jpg)

### P0-2. Any website open on your PC can talk to the Python service

- **What happens:** the Python service on port 8000 asks for no key and tells browsers that every website may read it (`analytics/app.py:287`). A bad page, open in your browser while PIE runs, could read your cards and send "close all" (`/emergency-squareoff`), which Java obeys.
- **Proof:** a request with the name of a foreign website was allowed, and the cards were returned to it. The close message itself was read in the code, not sent. Browsers may ask for permission first; that is no protection to rely on.
- **Today's damage:** paper positions and private cards only. It cannot place a real order. Other computers cannot reach it.
- **Change:** allow no foreign website, and ask for the service key that the other parts already use.
- **Could affect:** only calls from the website server and Java, which would send the key.

### P0-3. New trades end at 2:45 in the engine and at 3:00 in your rule

- **What happens:** your rule and the Risk Engine say 1:30 to 3:00, and the desk shows it. The finder stops at 2:45 (`finder.py:61`). Setups between 2:45 and 3:00 are refused as "outside entry hours".
- **All studies of past days used 2:45 as well,** so the past results belong to 2:45.
- **Your decision, not mine:** keep 2:45 and write it into the rule and on the screen, or change the engine to 3:00. I would **keep 2:45**: it is what was tested, only 25 minutes remain until 3:10, and Monday's test stays the same.
- **Could affect:** number of trades. Changing the engine would change the paper-test baseline.

## P1

| No. | What is wrong | Proof | Change | Could affect |
|---|---|---|---|---|
| P1-1 | The map says "Swept" and never corrects it when price later closes beyond the level for good | Last 60 days stored here: in 72 of 249 cases (29%) the whole last hour closed beyond a level still marked "Swept". On 18 December the same price, 25,785.55, was "Swept" in one list and "Change of character up" in the other | Show "Swept, then broken" | Map and the AI's explanation. No trade |
| P1-2 | Breaker blocks and inverse gaps stay on the map after price has closed through them again | 109 of 325 (34%) | Remove them, or mark "used up" | Map only |
| P1-3 | "Price is in the premium half" also when price is above the whole range | 24 of 60 days | Say "above the last range" | Map text only |
| P1-4 | When Java refuses a plan, Python still counts the session as used, so no second setup of that session is tried | `service.py:249`: marked before the answer | **Decision:** keep, or free the session after a refusal. I would keep it during the paper test and count how often it happens | Number of trades |
| P1-5 | The Python "emergency exit" can never fire: it looks for words that the engine never writes | `app.py:205, 213` | Remove it. The real exits are in Java and work | None |
| P1-6 | An open trade shows its last price without saying how old it is | `DeskService.java:91` | Show the time, and "old" after 10 seconds | Position card |
| P1-7 | The first option engine still runs every 2 seconds for five indices, and Java stores each answer twice. No page uses it | `app.py:150`, two listeners | Switch it off after the paper test | Old tables. Saves work on your laptop |
| P1-8 | Pages have no address. Reload returns to the desk; Back leads out of the page | Tested | Give each page an address | Menu only |
| P1-9 | An owner's call to `/api/mode` could put the gateway on AUTO, its word for live, in memory. Real orders stay refused, but paper buying stops | `ModeManager.java:28` | Refuse it there as well | No screen uses it |
| P1-10 | "Order by hand" starts with 3 lots. From ₹2 lakh the fewest is 6, so the order is refused | `ManualOrder.tsx`, `RiskEngineService.java:73` | Start with your usual number | Form only |
| P1-11 | Capital & Risk says paper trades fill "at the last price". They buy at the asking price and sell at the bid | `Journal.tsx:41`, `PaperTradeService.java` | Correct the sentence | Text |
| P1-12 | A new card is below the first screen: the tabs start about 1,200 pixels down | Picture `desk-no-setup` | Move the tabs up, or shorten the side card | Layout of the desk |
| P1-13 | Only the first strike's refusal is kept; the others are not shown | `options.py:162` | Store and show each strike's answer | Card; the choice stays the same |
| P1-14 | Refusals of Java are on the card, but not in "Missed and refused" | `MissedTrades.tsx` | Add them | One tab |

## Cosmetic

| What | Where |
|---|---|
| The limits dialog always says "PIE Trader takes no trade until you choose these", also when they are set | `TradingSetup.tsx` |
| "Broker reconciled" has a green mark with no result in it | Performance |
| Names of levels lie on top of each other on the small chart | `Charts.tsx` |
| The strike table is cut at the right on a 1280 wide screen | `OptionChain.tsx` |
| "+ ₹14,300" breaks into two lines in the journal | `Journal.tsx` |
| A member's page is called "Trading Desk" and has no trading | `WorkspaceShell.tsx` |

## The same thing in two places

| What | Places | My advice |
|---|---|---|
| Which side | Desk, Market Intel | Full on Market Intel, short on the desk |
| Open positions; missed trades | Desk, Trade Management | Leave, same component |
| Paper results | Capital & Risk, Performance, Paper test | Leave until the paper test ends |
| Sample desk, five AI files, double Java senders, second broker login | Code only | Remove after the paper test |

## Missing against your picture

Not defects. Each needs your yes as a feature: Home, Zone & Structure, Trade Cards and Settings pages; full card states; strike comparison; seller zones; touch counts and stored zones; zones of 30 minutes and more; IDM, rejection and reclaimed blocks; BTST and positional; two entry methods.

## Leave as it is

The side by four of five charts. The finder and the selector. Stop, lots, exits 1:3, 1:6, 1:10. All Risk Engine limits. One trade for each session and index. Paper buying at the ask and selling at the bid. Feed watch, position check, audit record, paper test. Paper and live lock. Who sees what. Replay. Honest words such as "proves nothing yet".

## My proposal for the first controlled phase

Only after your yes, and **not on the live day**:

1. P0-1 and P0-2.
2. P1-1, P1-2, P1-3, P1-10, P1-11 and the cosmetic texts.
3. P0-3 and P1-4: your two decisions, no code until then.

Nothing in it changes a trading rule.

## Parked work, outside the baseline

Two entry methods and the 1-minute watch entry, not approved.

- Commit `d1051605e732965bacacc06a479fefc0746ab368`, child of the baseline. Never pushed, and removed from the project's git.
- File: `PARKED_two_methods.zip`, with full copies of nine files, the patch, a git bundle and checksums. Recovery was tested on a separate copy: all nine files came back identical.
- New: `pie_trader/live/methods.py`, `pie_trader/live/watched.py`. Changed: `pie_trader/live/service.py`, `analytics/app.py`, `analytics/chart_intelligence.py`, `ui/server.ts`, `ui/src/components/TradingDesk.tsx`, `ui/src/services/pieApiClient.ts`, `ui/tests/loginFlow.test.ts`.
