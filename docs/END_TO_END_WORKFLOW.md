# From login to the end of the day

> Baseline: commit `beda1576f7d29dd048d5017d061a3ef1c0a24d8c`, branch `feature/local-setup-genai-login`. Audit of 20 December 2026. Nothing in the application was changed.

States: **DONE** works, seen in the test. **PARTIAL** works for a part. **MOCK** made-up data. **BROKEN** wrong or never fires. **MISSING** not in the code. **UNVERIFIED** built, needs a live market day or a real broker.

| Step | What happens | Where | State |
|---|---|---|---|
| 1. Login | Keycloak, password, authenticator code for the owner. The website keeps the session in an encrypted cookie | `ui/server/auth` | DONE |
| 2. Broker | Owner types the 6-digit code. Website sends the stored login to Java once | `AngelOnePanel`, `/api/broker/login` | DONE, also on your PC |
| 3. Token | Kept in memory by Java, renewed after 20 hours, gone when Java restarts. **It is never marked as ended** | `AngelSessionManager.java:136, 165` | BROKEN, P0-1 |
| 4. Subscription | Five indices, VIX, futures, 20 strikes on each side, followed as the market moves | `LiveStrikes`, `AngelWebSocketClient` | DONE; live day UNVERIFIED |
| 5. Feed loss | Noticed after a minute, opened again, missed minutes fetched, email | `FeedWatch` | DONE with the stand-in |
| 6. Candles | Minutes are built, then 3, 5, 15, 30 | `service.py:160`, `finder.py:136` | DONE |
| 7. Option chain | Prices, OI and bid and ask of each followed strike | `options.py:99` | DONE |
| 8. Forecast card | None. A card appears only at the moment of entry | | MISSING |
| 9. Watch and confirm | Inside the engine only: block touched, waiting for the break | `finder.py:316, 340` | PARTIAL, not shown |
| 10. Setup found | Side, session, level, room of 1:3, then strike, writers, spread, stop 6 to 10% | `finder.py`, `options.py:132` | DONE on past prices; live day UNVERIFIED |
| 11. Plan | 1:3, or 1:10 on expiry day; bigger only when proven | `selector.py` | DONE |
| 12. Plan sent | By itself, at once, valid for 5 minutes. **You do not approve it** | `service.py:250` → `pie.trade.plans` | DONE |
| 13. Checks in Java | Age, live price, moved less than a quarter of the stop, spread | `OrderManager.java:54` | DONE |
| 14. Risk approval | Amount, lots, session, day and week loss, trades, two losses, pause. Keeps the money aside | `RiskEngineService.java:63` | DONE |
| 15. Paper buy | At the asking price, all at once | `PaperTradeService` | DONE |
| 16. Management | Every second: stop, steps, target; 3-minute chart after half is sold | `ExitEngine`, `PlayBook` | DONE with test prices |
| 17. Price missing | The stop cannot work; email after a minute | `ExitEngine.java:105` | DONE; the screen does not say how old the price is, P1-6 |
| 18. Exit | At the bid. 3:10 sells everything | `SquareOffService` | DONE |
| 19. Journal | Trade, charges, R, reason, audit record | `JournalService`, `AuditLog` | DONE |
| 20. Check against the Risk Engine | Every minute | `PositionCheck` | DONE |
| 21. Check against the broker | Only for real orders | `history` package | UNVERIFIED; there are no real orders |
| 22. Paper test | Counts sessions and compares live with final candles | Performance, Paper test | Starts Monday |
| 23. Live | Locked in two places | `OrderManager.java:57` | Locked, as decided |

## What you can do today

**Yes:** sign in, connect Angel One, see prices, side, map, chain, research and replay; let PIE trade NIFTY on paper by itself; place a paper order by hand; close everything; change your limits; read the results; add people.

**No:** place a real order; approve or skip a card; close one of several positions; see a setup before it is an entry; hold a position overnight; use Mirae; see a seller zone.

**Built and waiting for the first live day:** steps 4, 5, 10, 12 to 18 with real prices. Monday is the first proof.

## Monday, 21 December

Nothing changed. In the morning, as before:

    cd /e/pie_trader_system/pie-trader
    git pull origin feature/local-setup-genai-login
    bash scripts/start.sh

1. Stop the IntelliJ gateway before, start it after. **Do this every morning of the test**, not only Monday: that is the way around P0-1.
2. Connect Angel One before 9:10.
3. Look at System health: nine parts must work, Kafka too.
4. Leave the laptop on until 4:15.

## Before any real order, later

| Missing | Why |
|---|---|
| Real fill price and part fills from the broker | Today's live code takes the last price when the broker gives none |
| The broker's order book after a lost answer | Or a trade may exist that PIE does not know |
| One broker login for prices and orders | The order code uses another login class |
| Stop kept at the broker | Today the stop is only in PIE. If the laptop stops, there is no stop |
| P0-2 closed | |
