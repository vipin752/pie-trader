# Who does what

One rule, one place. A rule is never written twice, and a screen never decides.

| Part | Owns | Never does |
|---|---|---|
| **Java gateway** `backend/pietrader-gateway` | People, roles and access; broker login; orders, positions, exits, journal | Show screens; find setups |
| **Java Risk Engine** `java/pie-risk-engine` | Approved amount, lots, daily loss; the last yes or no on every order | Talk to the browser or the broker |
| **Python** `analytics`, `pie_trader` | Market intelligence: candles, structure, setups, strikes, news, FII and DII, past days; turning a broker's file into rows | Place orders; know users |
| **Website server** `ui/server.ts` | The login session and cookies; encrypted forms; emails; passing requests on to Java and Python | Trading rules |
| **Screens** `ui/src` | What the user sees and types | Decide anything; invent numbers |
| **Keycloak** | Passwords, sign-in, authenticator codes, role claims | Anything about trading |
| **GenAI** `pie-genai-platform` | Talking to the user, explaining | Orders, access, limits |
| **PostgreSQL** | One schema for each owner, written only by that owner | |

| Schema | Written by |
|---|---|
| `access` | Java gateway, package `com.pietrader.access`, Flyway |
| `public` | Java gateway: signals, executions, journal |
| `history` | Java gateway, package `com.pietrader.history`, Flyway: each person's broker trades |
| `audit` | Java gateway, package `com.pietrader.audit`, Flyway: the record of every decision, market days, holidays. It can only grow |
| `risk` | Risk Engine, Flyway |
| `intelligence` | Python |
| `app` | Website server |

## Still in the website server, and moving to Java

Done in this order, one page at a time, so that everything keeps working between steps.

| Step | What | Today |
|---|---|---|
| 1 | People, roles, who may register or connect a broker | **In Java** |
| 2 | Broker logins, connections and manual order approval | `ui/server/broker` |
| 3 | Desk: positions, money, profit and loss | **In Java** for the owner (`com.pietrader.desk`); other users still see samples |
| 4 | Trading limits: amount, style, trades a day | Kept in `ui/server/profile`, enforced by the Risk Engine |
| 5 | Plans and payments | `ui/server/subscription` |
| 6 | Registration and email codes | `ui/server/identity` |

## Pages

| Page | Numbers |
|---|---|
| Register, email code, sign in, plans, trading limits | Real |
| Admin | Real, from Java |
| Brokers | Real, once Angel One is connected |
| Performance, own broker account | Real: broker's API and statements (`docs/BROKER_HISTORY_INTEGRATION.md`) |
| Performance, Paper test | The owner only: real records of the paper trades (`docs/PAPER_TEST.md`) |
| System health | Owner, Developer, QA: which parts work. No money, no prices |
| Performance, PIE Trader's results | Past, paper and live apart. Public address closed (`docs/PUBLIC_PERFORMANCE_TRANSPARENCY.md`) |
| Owner: Home, Trading Desk, Option Intelligence, Market Intelligence, Risk & Capital | Real, once Angel One is connected |
| Owner: Trade Cards | Cards from Python (`intelligence.setups`), what became of them from the record (`audit.event`); joined in Java (`desk/CardBoard.java`) |
| Owner: Zone & Structure, targets and strikes on a card | Python, from stored candles (`live/zones.py`, `live/tiers.py`). Research: no trade reads them |
| Settings, Modules | Links, colours, the fixed rules in words, and what is planned |
| Everyone else: Trading Desk, Option Intelligence, Market Intelligence | A real market day, at least 30 days old, with its date. `pie_trader/live/delayed.py` decides the day; nothing can ask for a newer one |
| Everyone else, after connecting their own broker | Also live index prices from that account. Their own live desk is not built yet |

No page shows made-up numbers. The old sample desk still exists behind `/api/desk/*` in
`ui/server.ts` with its tests, but no page uses it.

**Why 30 days:** SEBI allows price data for education only after 30 days (circular of 8 May 2026),
and the owner's Angel One prices are for the owner.

## Brokers

| Broker | State |
|---|---|
| Angel One | Prices, candles, option chain; paper orders only |
| Mirae Asset (m.Stock), Type B | Login and prices in Java (`com.pietrader.broker.mirae`), not used by any page yet. Check it with `docs/postman` |
