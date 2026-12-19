# What is in the code, and what talks to what

> Baseline: commit `beda1576f7d29dd048d5017d061a3ef1c0a24d8c`, branch `feature/local-setup-genai-login`. Audit of 20 December 2026. Nothing in the application was changed.

States: **DONE** works, seen in the test. **PARTIAL** works for a part. **MOCK** made-up data. **BROKEN** wrong or never fires. **MISSING** not in the code. **UNVERIFIED** built, needs a live market day or a real broker.

## Parts

| Part | Where | Starts at | Files |
|---|---|---|---|
| Screens, React 19 | `ui/src` | `main.tsx` → `App.tsx` | 44 |
| Website server, Express | `ui/server.ts`, `ui/server` | `server.ts`, port 3000 | 33 |
| Gateway, Java 21 | `backend/pietrader-gateway` | `PietraderGatewayApplication`, 8080 | 309 with tests |
| Risk Engine, Java 25 | `java/pie-risk-engine` | `PieRiskEngineApplication`, 8081 | 32 |
| Market engine, Python | `pie_trader/live`, `pie_trader/auto` | started by `analytics/app.py`, 8000 | 47 |
| First option engine, Python | `analytics/option_intelligence` | same process | 140 |
| Keycloak, PostgreSQL, Redis, Kafka, mail | `infrastructure`, `docker-compose.yml` | Docker | |

Tests at this commit, last full run 19 December: Python 279 passed, 3 skipped; option engine 97; gateway 469 run, 3 skipped, none failed; Risk Engine 30; website 90. They were not run again for this audit, because no code changed.

## Page to engine

| Page | Component | Website | Java | Python |
|---|---|---|---|---|
| Trading Desk | `TradingDesk`, `PlayCards`, `Decision`, `Charts`, `MissedTrades` | `/api/broker/desk, prices, plays, card, charts, missed, watched` | `DeskService`, `CardService`, `AngelLoginController` | `service.Intelligence`, `liquidity`, `pastday` |
| Market Intel | `OwnerPages.MarketIntel`, `Market`, `MarketNews` | `outlook, charts, wide, news` | `MarketWide` | `outlook`, `liquidity`, `news` |
| Options Intel | `OptionChain` | `option-chain` | `OptionChainService` | `chain` |
| PIE Intelligence | `Intelligence` | `ai`, `server/ai/companion.ts` | desk, journal | plays, charts, outlook, history |
| Trade Management | `TradeManagement`, `Journal`, `ManualOrder` | `journal, orders` | `JournalService`, `TradingOrchestrator` | `pastday` |
| Capital & Risk | `CapitalAndRisk`, `TradingSetup` | `funds`, `/api/profile` | Risk Engine | none |
| Research | `TradeHistory`, `PastDay`, `PastSetups` | `history, replay, past-day` | none | `history`, `pastday` |
| Performance | `Performance`, `PaperTest` | `/api/history/*`, `paper-test`, `events` | `history`, `audit` packages | `statement`, `performance`, `validation` |
| System health | `SystemHealth` | `/api/system/health` | `TeamHealth` | `/last-candle` |
| Admin | `People` | `/api/people/*` | `access` package | none |

## Messages (Kafka)

| Topic | From | To | Used for trading |
|---|---|---|---|
| `pie.market.ticks` | Angel One feed, Java | Python | Yes |
| `pie.market.candles` | Java history loader | Python | Yes |
| `pie.trade.plans` | Python `service.py:250` | Java `TradePlanConsumer` | Yes, the only way to an automatic trade |
| `pie.trade.structure` | Python `service.py:213` | Java `TradeStructureConsumer` | Yes, exit after half is sold |
| `pie.market.state` | Java, every 2 s | Python, first engine | No |
| `pie.position.events` | Java | Python, first engine | No effect on a trade |
| `pie.squareoff.signals` | Python, first engine | Java `SquareoffConsumer` | Can **close** a position; P0-2, P1-5 |
| `pie.analytics.results` | Python, first engine, every 2 s | Java, read **twice** | No. Fills old tables and a card no page shows |
| `pie.alerts`, `pie.trade.events` | Java | nobody | No. Emails use `audit.event` |

## Timed jobs in Java

| Job | When |
|---|---|
| Exits: stop, steps, target, 15:10 | every second |
| Feed check; charts check | 5 s; 60 s |
| Positions against the Risk Engine | 60 s |
| Strikes around the market | 10 s |
| Unreported closes to the Risk Engine | 10 s |
| Official closing prices | 16:05 to 22:35, each half hour |
| Read the broker's trades | after 15:45 |
| Clear old day values | 15:35 |

## Database

| Schema | Tables | Owner | Links |
|---|---|---|---|
| `intelligence` | candles, option_candles, setups, option_outcomes, official_close, fii_dii, fii_positions, news; first engine: analytics_result, regime_log, probability_log, market_state, option_chain_snapshots | Python | none; joined by index and time |
| `risk` | client_approval, risk_trade, order_approval, risk_decision_log, day_ledger, close_event_log | Risk Engine | risk_trade and order_approval → client_approval |
| `public` | trade_journal, trade_execution, trade_exit, trade_signals | Gateway | by trade number, no database link |
| `audit` | event, emailed, holiday, market_day, paper_test | Gateway | emailed → event |
| `history` | account, fill, broker_order, position, import, consent, publication | Gateway | the first four → account |
| `access` | member, site_setting, access_log | Gateway | none |
| `app` | account, trader_profile, broker_login, broker_connection, data_source, order_approval, subscription, payment_order, email_code, user_desk, and five from the first AI design | Website | most → account |

One setup keeps one number from Python (`finder.py:95`) through the plan, the Risk Engine, the journal and the audit record. That is what a "setup ID" on screen would use.

Open positions are in Redis, not in PostgreSQL. `risk.day_ledger` and `risk.close_event_log` exist, and no code reads or writes them.

## Paper and live

| Lock | Where | State |
|---|---|---|
| `trading.mode=PAPER`, `trading.live.enabled=false` | `application.properties:123, 125` | DONE |
| Every buy checks both | `OrderManager.java:57` | DONE, only place that can buy |
| A paper position is always sold on paper | `SquareOffService.java:136` | DONE |
| Mode can be changed while running | `POST /api/mode`, owner only, no button | Real orders stay refused; paper buying stops, see P1-9 |

## Written twice, or not used

| What | State |
|---|---|
| `agentOrchestrator`, `toolRegistry`, `llmGateway`, `pieGenAiPlatformBridge`, `backendBridge` | No page or server route uses them; tests only |
| Website sample desk `/api/desk/*` | MOCK, tests only |
| Java message senders, each as a class and again under `impl` | One of each pair is enough |
| `AngelAuthService` beside `AngelSessionManager` | Two logins. Real orders would use the first, prices the second |
| `BreakoutTriggerEngine`, `TradeCardMapper`, `StatsService`, trade locks in Redis | First version; no trade depends on them |
| First option engine | Runs every 2 s for five indices; no page reads it |
