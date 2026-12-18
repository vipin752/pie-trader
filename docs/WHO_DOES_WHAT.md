# Who does what

One rule, one place. A rule is never written twice, and a screen never decides.

| Part | Owns | Never does |
|---|---|---|
| **Java gateway** `backend/pietrader-gateway` | People, roles and access; broker login; orders, positions, exits, journal | Show screens; find setups |
| **Java Risk Engine** `java/pie-risk-engine` | Approved amount, lots, daily loss; the last yes or no on every order | Talk to the browser or the broker |
| **Python** `analytics`, `pie_trader` | Market intelligence: candles, structure, setups, strikes, news, FII and DII, past days | Place orders; know users |
| **Website server** `ui/server.ts` | The login session and cookies; encrypted forms; emails; passing requests on to Java and Python | Trading rules |
| **Screens** `ui/src` | What the user sees and types | Decide anything; invent numbers |
| **Keycloak** | Passwords, sign-in, authenticator codes, role claims | Anything about trading |
| **GenAI** `pie-genai-platform` | Talking to the user, explaining | Orders, access, limits |
| **PostgreSQL** | One schema for each owner, written only by that owner | |

| Schema | Written by |
|---|---|
| `access` | Java gateway, package `com.pietrader.access`, Flyway |
| `public` | Java gateway: signals, executions, journal |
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
| Owner's dashboard: prices, side, money, positions, plays, past day, news | Real, once Angel One is connected |
| Dashboard of other users | **Samples** |
| Option Chain | Owner: real, from `com.pietrader.options` (Angel One prices) and `pie_trader/live/chain.py` (its reading). Others: **sample** |
| Market Intel, Capital & Risk | Owner: real. Others: **samples** |
| Basket | Others only: **sample** |
