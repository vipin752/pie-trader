# Every action, from the click to the answer

> Baseline: commit `beda1576f7d29dd048d5017d061a3ef1c0a24d8c`, branch `feature/local-setup-genai-login`. Audit of 20 December 2026. Nothing in the application was changed.

States: **DONE** works, seen in the test. **PARTIAL** works for a part. **MOCK** made-up data. **BROKEN** wrong or never fires. **MISSING** not in the code. **UNVERIFIED** built, needs a live market day or a real broker.

Read = changes nothing. Change = writes or orders. All `/api/broker/*` need the owner's session (`ui/server.ts` line 748). The website passes the owner's Keycloak token to Java; Java checks the right again (`SecurityConfig.java`). All screens keep the last good value when an answer fails and show the error; the desk adds "The values below are the last ones received."

## Reading the market

| Action | Component | Website address | Java or Python | Comes from | Risk Engine | State |
|---|---|---|---|---|---|---|
| Open the desk, every 5 s | `TradingDesk` | GET `/api/broker/desk` | Java `DeskController` → `DeskService.today` | Redis positions, `public.trade_journal`, Risk Engine | Reads limits | DONE |
| Index prices | `Prices` | GET `/api/broker/prices` | Java `AngelLoginController /test/ltp`, five calls, kept 3 s | Angel One | No | DONE |
| Side and cards, every 5 s | `Side`, `PlayCards` | GET `/api/broker/plays` | Python `/plays/NIFTY` and Java `/api/audit/plans` | `intelligence.setups`, `audit.event` | No | DONE |
| Card in rupees, every 10 s | `Decision.InRupees` | GET `/api/broker/card` (symbol, option, expiry, entry, stop, play) | Java `CardService.read` | Live option price | Preview, reserves nothing | DONE |
| Both charts, option dropdown | `Charts.TwoCharts` | GET `/api/broker/charts` (symbol, option, expiry, until) | Python `two_charts` (`liquidity.py:177`) | `candles`, `option_candles` | No | DONE |
| Liquidity map, every 30 s | `Charts.LiquidityMap` | same address | Python `read_map` (`liquidity.py:141`) | `candles` | No | PARTIAL, P1-1 to P1-3 |
| Missed | `MissedTrades` | GET `/api/broker/missed` | Python `pastday.missed`, kept 60 s | `candles`, `option_candles` | No | DONE |
| Other indices, every 15 s | `WatchedIndices` | GET `/api/broker/watched` | Python `watched` | engines in memory | No | DONE |
| Next opening | `OpeningOutlook` | GET `/api/broker/outlook` | Python `outlook.py` | `candles`, `official_close` | No | DONE |
| Sectors, shares, world | `MarketAround` | GET `/api/broker/wide` | Java `MarketWideController` | Angel One | No | UNVERIFIED live |
| News, FII, DII | `MarketNews` | GET `/api/broker/news` | Python `news.overview` | `news`, `fii_dii`, `fii_positions` | No | DONE / headlines UNVERIFIED |
| Index, expiry on Options Intel, every 15 s | `OptionChain` | GET `/api/broker/option-chain` (symbol, expiry) | Java `OptionChainController` → Python `/chain/read` | Angel One, `option_candles` | No | DONE |
| Funds | `CapitalAndRisk` | GET `/api/broker/funds` | Java `AngelLoginController` | Angel One | No | DONE |
| Journal and curve | `Journal` | GET `/api/broker/journal` | Java `JournalService` | `public.trade_journal` | No | DONE |

## Research

| Action | Website address | Behind it | State |
|---|---|---|---|
| Period | GET `/api/broker/history?days=30,180,365,2200` | Python `history.trades`; "still reading" while it starts | DONE |
| Filters, pages | none | In the screen only | DONE |
| Open a trade | GET `/api/broker/replay?at=` | Python `history.replay` | DONE |
| Replay buttons, slider | none | In the screen only | DONE |
| Check a past day | GET `/api/broker/past-day` (day, strike, type) | Python `pastday.review` | DONE |
| Ask PIE Intelligence | POST `/api/broker/ai` (question), 20 a minute | Website collects facts from Java and Python; model on your PC, or fixed answers | DONE; model UNVERIFIED |

## Actions that change something

| Action | Website address | Java | Writes | Risk Engine | State |
|---|---|---|---|---|---|
| Save limits | POST `/api/profile` (amount, approval, style, trades a day) | Risk Engine `PUT /clients/{id}/approval` first, then the profile | `risk.client_approval`, `app.trader_profile` | **Decides** | DONE |
| Buy by hand | POST `/api/broker/orders` (symbol, strike, type, lots) | `/api/manual-trade/quote`, then `/api/manual-trade` → `TradingOrchestrator.forceExecute` | position, `risk_trade`, journal, audit | **Decides** | UNVERIFIED live |
| Approve with the emailed code | POST `/api/broker/orders/:id/approve` | as above, with an approval number | `app.order_approval`, `risk.order_approval` | **Decides** | UNVERIFIED live |
| Cancel the approval | POST `/api/broker/orders/:id/cancel` | none | `app.order_approval` | No | DONE in tests |
| Close all now | POST `/api/broker/close-all` | `/api/squareoff` → `SquareOffService` | journal, audit, Risk Engine close report | Told afterwards | DONE in tests |
| Save, delete broker login | POST, DELETE `/api/broker/saved-login`, encrypted in the browser | none | `app.broker_login`, encrypted | No | DONE |
| Connect Angel One | POST `/api/broker/login` (code), 5 tries in 15 min | `AngelLoginController` | token in memory only | No | DONE; P0-1 |
| Read today's trades | POST `/api/history/read` | `HistoryController` | `history.*` | No | DONE with the stand-in |
| Add a statement | POST `/api/history/statement`, up to 5 MB | Python reads the file, Java stores | `history.*` | No | DONE |
| Delete this history | DELETE `/api/history/mine/:account` | `HistoryController` | `history.*` | No | DONE in tests |
| Open or close the public page | POST `/api/history/open` | `HistoryController` | `history.publication` | No | DONE |
| Count the paper test again | POST `/api/broker/paper-test/start` | `AuditController` | `audit.paper_test` | No | DONE in tests |
| Admin: add, role, broker, remove, switches | POST `/api/people/*` | `PeopleController` | `access.*` | No | DONE |
| Member: connect, disconnect own broker | `/api/brokers/*` | none, the website keeps it | `app.broker_connection` | No | UNVERIFIED with a real second account |
| Register, code, plan, payment, sign out | `/api/auth/*`, `/api/account/*`, `/api/subscription/*` | Keycloak | `app.*` | No | DONE; payment UNVERIFIED |

## Buttons people may expect and that do not exist

| Missing | Where it would belong |
|---|---|
| Close one position; change its stop | Active trades |
| Approve or skip a card | Trade card. Today the card is bought by itself |
| Reconnect while it says "Connected" | Trading Desk, Brokers |
| Chart timeframe, zoom, turn zones on and off | Both charts |
| Compare strikes | Options Intel, trade card |
| Switch paper and live | By design there is none. Live is locked |

## Addresses that no screen uses

| Address | What it is | State |
|---|---|---|
| Website `/api/desk/*`, 20 addresses | The first sample desk with made-up prices; only tests call it. Its buying addresses are blocked unless a demo switch is on | MOCK |
| Java `/api/dashboard`, `/trade-card`, `/positions`, `/risk`, `/journal`, `/stats`, `/signals/*`, `/options/summary`, `/options/dashboard`, `/execution/*`, `/mode` | First version of the gateway | Not used by a page |
| Java `/api/broker/mirae/*` | Mirae login and prices | UNVERIFIED |
| Java `/api/broker/test/order` | Only returns a sentence. It places nothing | Not used |
| Python `/option-summary`, `/scan-*`, `/best-trade`, `/test-kafka`, `/emergency-squareoff`, three `/ws/*` | First option engine | Not used by a page; see P0-2 |
