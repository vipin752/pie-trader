# Page by page: what the screen really does

> Baseline: commit `beda1576f7d29dd048d5017d061a3ef1c0a24d8c`, branch `feature/local-setup-genai-login`. Audit of 20 December 2026. Nothing in the application was changed.

**How it was looked at.** A copy of this commit ran with a stand-in for Angel One and real past NIFTY and option prices from the database. A script signed in as owner, member and Developer, opened every page and tab, and pressed its buttons. Deleting, removing and inviting were covered by the separate walk of 19 December. Pictures are in `audit/screens/`; they are in the owner's zip of the audit and not in the repository. Pictures named SAMPLE hold test cards and trades made for the picture. In long pictures the menu and top bar stand in the middle: that is the camera, not a fault.

**Not seen:** a live market day, the real Angel One, a running Kafka (it was off in this test, so System health shows it as down), news headlines (blocked here).

States: **DONE** works, seen in the test. **PARTIAL** works for a part. **MOCK** made-up data. **BROKEN** wrong or never fires. **MISSING** not in the code. **UNVERIFIED** built, needs a live market day or a real broker.

## Your ten pages against the menu

| Page you asked for | In the menu today | State |
|---|---|---|
| Home / Dashboard | No. After login the Trading Desk opens | MISSING |
| Trading Desk | Trading Desk | DONE, live day UNVERIFIED |
| Market Intelligence | Market Intel | PARTIAL: no narrative, no scenarios |
| Zone & Structure | No page. Parts are in the liquidity map on Market Intel | PARTIAL |
| Option Intelligence | Options Intel | PARTIAL: chain, no strike comparison |
| Trade Cards | No page. Cards are a tab on the Trading Desk | PARTIAL |
| Research & Replay | Research & Replay | DONE |
| Performance / Journal | Performance; the journal is on Trade Management | DONE |
| Risk & Capital | Capital & Risk | DONE |
| Settings | No page. Limits are a dialog, colours a button, broker keys on Brokers | MISSING |

Also in the menu: PIE Intelligence, Trade Management, Brokers, System health, Admin. The menu is `ui/src/components/WorkspaceShell.tsx` line 21; the choice of page is `ui/src/App.tsx` from line 160.

## Before the workspace

| Screen | What it does | State |
|---|---|---|
| Register, emailed code, sign in, authenticator code | Account in Keycloak, 6-digit code by email | DONE |
| Plans | Free demo works. Paid plans need Razorpay keys | DONE / UNVERIFIED with real payment |
| Broker step | Owner: Angel One. Member: own broker, or skip | DONE |

![Register](audit/screens/register.jpg)
![Sign in](audit/screens/sign-in.jpg)
![Email code](audit/screens/email-code.jpg)
![Broker step](audit/screens/broker-step.jpg)

## Around every page

| Control | Behaviour | State |
|---|---|---|
| Logo | Goes to the start page | DONE |
| Fold menu, light and dark colours, sign out | Work; the folded menu is remembered | DONE |
| Chips: market state, Paper, Live orders off | From Java every 5 seconds. Hover shows why and the last price time | DONE, except the fault P0-1 |
| Phone: four buttons and More | Work | DONE |
| Address of each page | None. Reload always returns to the Trading Desk, and Back leads to `/?signin=cancelled` | PARTIAL |

![Light colours](audit/screens/desk-light.jpg)

## 1. Trading Desk

`TradingDesk.tsx` line 51. Top to bottom: five index prices, **NIFTY 50: which side**, five tabs, and Capital and risk on the right.

| Part | Current behaviour | State |
|---|---|---|
| Index prices | Five prices and the change since yesterday, with the time | DONE |
| Which side | Five charts, up or down, and the price where each turns. Day, week, month. Yesterday, opening, strike level, VIX, session. An old day is marked "historical" | DONE |
| Tab Top opportunities | Today's cards. None: says "Wait" and why | DONE, live day UNVERIFIED |
| Tab Active trades | Position with stop, price, target. "Close all now" asks first. Closed today | DONE with test data |
| Tab Both charts | NIFTY and one option, 5 minutes, option dropdown, four checks | PARTIAL: 5 minutes only, one zone, no names on zones |
| Tab Missed | Cards that expired, or the counted reasons for no trade | DONE |
| Tab Other indices | Side and setups of four indices, watch only | DONE |
| Change limits | Dialog: amount, approval, style, trades a day. Saved only if the Risk Engine agrees | DONE |

The tabs start about 1,200 pixels down on a laptop, so a new card is below the first screen.

![No setup](audit/screens/desk-no-setup.jpg)
![Cards, sample](audit/screens/desk-cards-SAMPLE.jpg)
![Active trade, sample](audit/screens/desk-active-SAMPLE.jpg)
![Close all, sample](audit/screens/desk-close-all-SAMPLE.jpg)
![Both charts](audit/screens/desk-both-charts.jpg)
![Missed](audit/screens/desk-missed.jpg)
![Other indices](audit/screens/desk-other-indices.jpg)
![Limits](audit/screens/dialog-limits.jpg)
![Not connected](audit/screens/desk-not-connected.jpg)

### The trade card

| Part | State |
|---|---|
| Option, side, plan, time found, valid until | DONE |
| Evidence score and the 12 checks: for, against, missing, too old | DONE |
| Entry, stop, targets, lots, rupees, charges, Risk Engine answer | DONE |
| Delta, gamma, theta an hour, IV, put to call, writers | DONE |
| How often 1:3, 1:6, 1:10 were reached before | DONE |
| Both charts of that moment | DONE |
| States shown: Candidate, Rejected, Expired, Filled on paper, Bought and finished | PARTIAL: Forecast, Watch, Confirmation Pending, Risk Approved and Invalidated do not exist |
| ITM, ATM and OTM side by side | MISSING |
| Setup number on the card | MISSING on screen; it exists inside |

## 2. Market Intel

| Part | State |
|---|---|
| Which side (same card as the desk) | DONE |
| The next opening: last close and what followed such closes | DONE |
| Liquidity map: levels, sweeps, events, zones, range, OTE | PARTIAL: three labels mislead, see P1-1 to P1-3 |
| Sectors, big shares, world | DONE, live values UNVERIFIED |
| News, FII and DII | FII and DII DONE; headlines UNVERIFIED here |
| Narrative, scenarios, separate daily and actual bias | MISSING |

![Market Intel](audit/screens/market-intel.jpg)

## 3. Options Intel

| Control | Behaviour | State |
|---|---|---|
| Five index buttons | Load in 1 to 2 seconds each | DONE |
| Expiry dropdown | Weekly and monthly; reloads | DONE |
| Spot, put to call, IV, max pain, call wall, put wall | | DONE |
| Where writers sit | Near the market; change since yesterday once a day is stored | DONE |
| Gamma exposure | Marked "Model, not observed" | DONE |
| Strike table | Up to 24 strikes on each side of the market. No gamma, theta, vega or spread columns. Cut at the right on a 1280 wide screen; scroll sideways | PARTIAL |
| Compare strikes, best strike and why | | MISSING |

![Options Intel](audit/screens/options-intel.jpg)

## 4. PIE Intelligence

Eight ready questions and a free question. All eight gave an answer. Without an AI model, fixed rules answer, and the page says so. A real model: UNVERIFIED. It can order nothing.

![PIE Intelligence](audit/screens/pie-intelligence.jpg)

## 5. Trade Management

| Tab | Behaviour | State |
|---|---|---|
| Open positions | Same card as the desk | DONE with test data |
| Journal | Each closed paper trade with charges and R | DONE |
| Missed and refused | Same as the desk tab. It shows expired cards and counted reasons, not each refusal of Java | PARTIAL |
| Order by hand | Five indices, strike, type, lots. Locked while the market is closed. Larger orders need an emailed code | DONE, live day UNVERIFIED; default lots fault P1-10 |

![Open](audit/screens/trades-open.jpg)
![Journal, sample](audit/screens/trades-journal-SAMPLE.jpg)
![Missed](audit/screens/trades-missed.jpg)
![By hand](audit/screens/trades-by-hand.jpg)

## 6. Capital & Risk

Approved paper amount and all limits, the real money at Angel One kept apart, and the curve of the paper trades. State: DONE. One sentence under the curve is wrong, see P1-11.

![Capital and risk](audit/screens/capital-risk.jpg)

## 7. Research & Replay

| Control | Behaviour | State |
|---|---|---|
| Period: 1 month, 6 months, 1 year, everything | Loads | DONE |
| Filters: result, side, plan, day, movement, session | All change the list | DONE |
| Newer, Older, Open, Close | Work | DONE |
| Replay: Back, Play, Pause, Next candle, Decision, Day's end, slider, 1/3/5/15 minutes | All work; nothing later than the shown minute appears | DONE |
| Marks of your PAT script | Shows them | DONE |
| Check a past day, with a strike if you like | Works | DONE |
| Last setups in the past prices | Table | DONE |
| First touch against second, ITM against ATM, time windows | | MISSING |

![List](audit/screens/research-list.jpg)
![Replay](audit/screens/research-replay.jpg)
![Replay at the end](audit/screens/research-replay-end.jpg)
![Past day](audit/screens/research-past-day.jpg)

## 8. Brokers

Save, change and delete the login; connect with the 6-digit code; five prices. DONE, with the fault P0-1: when the broker ends the login, it still says "Connected" and there is no Connect button.

![Brokers](audit/screens/brokers.jpg)
![Fault](audit/screens/DEFECT-brokers-after-login-ended.jpg)

## 9. Performance

| Tab | Behaviour | State |
|---|---|---|
| My broker account | Read today's trades, add a statement, filters, delete | DONE; real Angel One answers UNVERIFIED |
| PIE Trader's results | Past, paper and live apart. "Open the public page" asks first | DONE |
| Paper test | Sessions, checks, signals, record, save the report | DONE; starts with the first live day |

![Mine](audit/screens/performance-mine.jpg)
![PIE results](audit/screens/performance-pie.jpg)
![Open dialog](audit/screens/performance-open-dialog.jpg)
![Paper test](audit/screens/performance-paper-test.jpg)

## 10. System health and Admin

Health: nine parts, market data of the day, warnings. Admin: invite, role, who may connect a broker, remove, two switches. DONE.

![Health](audit/screens/system-health.jpg)
![Admin](audit/screens/admin.jpg)

## What others see

| Person | Pages | State |
|---|---|---|
| Member | A real market day at least 30 days old, with its date; news of that day; option chain (empty until 30 days are stored); Brokers; own Performance | DONE, thin: no structure, no map |
| Brokers list of a member | Angel One works. 13 others say "Planned" | PARTIAL |
| Developer, QA | The member's pages and System health | DONE |

![Member desk](audit/screens/member-desk.jpg)
![Member market](audit/screens/member-market.jpg)
![Member options](audit/screens/member-options.jpg)
![Member brokers](audit/screens/member-brokers.jpg)
![Member performance](audit/screens/member-performance.jpg)
![Member PIE results](audit/screens/member-pie-results.jpg)
![Member phone](audit/screens/member-phone.jpg)
![Developer health](audit/screens/developer-health.jpg)
