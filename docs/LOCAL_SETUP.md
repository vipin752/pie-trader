# Local Setup — PIE Trader + PIE GenAI Platform

This is the real, step-by-step path to running the whole system on your
own machine: `backend/pietrader-gateway` (Java), `analytics/` (Python),
`ui/` (React + Vite, served by its own Express BFF), a local Keycloak
for auth, and the companion
[`pie-genai-platform`](https://github.com/vipin752/pie-genai-platform)
repository.

**Kubernetes is not part of this.** If you've seen `deploy/k8s/` and
wondered whether you need it to run things locally — you don't. See
[Kubernetes — not part of local setup](#kubernetes--not-part-of-local-setup)
at the bottom.

**Windows:** run the blocks marked *PowerShell*. Use `curl.exe`, not `curl`,
which is a different command in Windows PowerShell. Keep one window open per
running service.

**Memory:** on an 8 GB machine, start only Postgres, Redis, Kafka and
Zookeeper in Step 1, and skip Ollama in Step 6. Market questions do not need it.

## Every day: one command

After the first setup below, start everything in one Git Bash window:

```bash
bash scripts/start.sh
```

It starts the databases, Keycloak and the Risk Engine in Docker, then the gateway,
Python and the website, waits until each one answers, and names the part that does
not. To debug the gateway in IntelliJ, start it there first; the script leaves it
alone. `Ctrl+C` stops what it started. Logs are in `logs/`.

Which part owns what: [WHO_DOES_WHAT.md](WHO_DOES_WHAT.md).

## 0. Prerequisites

| Tool | Version used/verified in this repo |
|---|---|
| Docker + Docker Compose | any recent version (`docker compose version`) |
| Java (JDK) | 21 — `backend/pietrader-gateway/pom.xml`'s `<java.version>` |
| Maven | 3.9+, or the bundled `mvnw` / `mvnw.cmd` (no install needed) |
| Node.js | 22 (also works down to 20+; `ui/package.json` sets no floor) |
| Python | 3.11+ (`analytics/`), **3.12+** (`pie-genai-platform`) |
| `openssl` | for generating random secrets below (PowerShell alternative given) |

Clone both repositories side by side:

```bash
git clone https://github.com/vipin752/pie-trader.git
git clone https://github.com/vipin752/pie-genai-platform.git
```

Everything below assumes you're in `pie-trader/` unless stated otherwise.

## 1. Start core infrastructure (Postgres, Redis, Kafka)

```bash
cd infrastructure
cp .env.example .env
```

Fill in `.env` — generate real random values, never reuse an example:

```bash
# inside infrastructure/.env
openssl rand -base64 24   # use the output for POSTGRES_PASSWORD
openssl rand -base64 24   # REDIS_PASSWORD
openssl rand -base64 24   # PGADMIN_DEFAULT_PASSWORD
openssl rand -base64 32   # PIE_SESSION_SECRET (ui/'s own session signing key)
```

*PowerShell:* run this once per secret:

```powershell
cd infrastructure
Copy-Item .env.example .env
$b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join ''
```

Postgres keeps the password from its first start. If you change
`POSTGRES_PASSWORD` later, change it inside Postgres too.

Leave `ANGELONE_*` as `NA` if you're not testing broker connectivity yet. Do
not blank them: Compose then refuses to start anything. The gateway starts in
`PAPER` mode and does not log in to the broker unless you ask it to.
Leave `JWT_ISSUER_URI`/`JWT_AUDIENCE` for now — Step 2 sets those up for
real, from a Keycloak instance you're about to start.

Start just the infra services first (recommended — faster inner loop
than rebuilding every container on every code change):

```bash
docker compose up -d postgres redis kafka zookeeper
docker compose up -d kafka-ui pgadmin   # optional dashboards, skip on 8 GB
docker compose ps                       # postgres and redis should say "healthy"
```

Optional dashboards:

```bash
open http://localhost:8090                 # Kafka UI
open http://localhost:5050                 # pgAdmin (admin@pietrader.in / your PGADMIN_DEFAULT_PASSWORD)
```

## 2. Run a local Keycloak and configure it

**Quick way (recommended).** One script creates the databases for Keycloak and
the website in PostgreSQL, starts and configures Keycloak and pgAdmin, sets up
email, and writes the passwords and client secrets into the `.env` files. On Windows, run it in Git Bash:

```bash
bash scripts/setup-keycloak.sh
```

It is safe to run again and keeps existing users. Then continue with Step 3.

To see your own Angel One prices, register in the UI first, then make yourself
the platform owner and sign in again:

```bash
bash scripts/setup-keycloak.sh you@example.com
```

The rest of this step describes the same setup by hand, for reference.

### By hand

`backend/pietrader-gateway` is now a real OAuth2 resource server — it
needs a real issuer to validate tokens against, even for local dev.

```bash
cd infrastructure && docker compose up -d keycloak
```

It needs a `keycloak` database and login in PostgreSQL first; the script's
"PostgreSQL" part shows the statements.

Open `http://localhost:8180`, log in as `admin`/`admin`, and:

1. **Create a realm** named `pie-trader`.
2. **Create the API client** (what the gateway validates tokens against):
   - Clients → Create client → Client ID: `pie-trader-api`
   - Client authentication: **Off**, Standard flow: **Off** (this client
     represents the protected API, not something that logs in)
   - Under this client's **Roles** tab, create: `trader.read`,
     `trader.execute`, `trader.manual`, `trader.squareoff`,
     `trader.admin`, `trader.ops` — these map exactly to
     `backend/pietrader-gateway`'s `SecurityConfig` authorities (see
     `qa/keycloak-jwt-integration-report.md`).
   - Create a realm group per role (or reuse one group with multiple
     roles for local testing) and assign your own user to it under
     **Users → (your user) → Role mapping**, filtering by client
     `pie-trader-api`. Start with `trader.read` only.
   - The user also needs an email, **Email verified: On**, and a non-temporary
     password (Credentials tab). `ui/` rejects an unverified email.
3. **Create the web client** (what `ui/`'s Express BFF uses — see
   `ui/.env.example`'s own notes on why this must be confidential, not
   the public SPA client a pure-browser flow would use):
   - Clients → Create client → Client ID: `pie-trader-web`
   - Client authentication: **On** (confidential — `ui/server.ts`
     exchanges the code server-side and can hold a secret safely)
   - Standard flow: **On**
   - Valid redirect URIs: `http://localhost:3000/api/auth/oauth/oidc/callback`
   - Valid post logout redirect URIs: `http://localhost:3000/*`
   - Web origins: `http://localhost:3000`
   - Save, then copy the **Client secret** from the Credentials tab.
4. **Add the audience mapper** so `pie-trader-web`'s tokens are accepted
   by `pie-trader-api`:
   - `pie-trader-web` client → Client scopes → `pie-trader-web-dedicated`
     → Add mapper → By configuration → Audience
   - Included Client Audience: `pie-trader-api`
   - Add to access token: **On**
5. **Add the permissions mapper** (the actual authorization claim):
   - Same dedicated scope → Add mapper → By configuration → User Client Role
   - Client ID: `pie-trader-api`
   - Token Claim Name: `permissions`
   - Multivalued: **On**, Add to access token: **On**
6. **Create the Gen AI service client** (`pie-genai-platform` logs in as
   itself, not as you):
   - Clients → Create client → Client ID: `pie-genai-service`
   - Client authentication: **On**. Tick **Service accounts roles**; untick
     Standard flow and Direct access grants.
   - **Service accounts roles** tab → Assign role → filter by clients →
     `pie-trader-api` / `trader.read`. Assign nothing else: this is what keeps
     the AI service unable to trade.
   - Client scopes → `pie-genai-service-dedicated` → add the same two mappers
     as in items 4 and 5.
   - Copy the **Client secret** from the Credentials tab for Step 6.

At this point a real login against this realm produces a JWT with
`iss`, `aud: ["pie-trader-api"]`, and a `permissions` array — exactly
what `PermissionsAuthoritiesConverter` expects (see
`backend/pietrader-gateway/src/main/java/com/pietrader/config/`).

## 3. Start the Risk Engine, then the Java gateway

The Risk Engine (Java 25) decides on every order, paper and live. Docker builds
it, so you do not need Java 25 yourself. The script in Step 2 has already
written its key into the three `.env` files.

```bash
cd infrastructure
docker compose up -d --build risk-engine
curl localhost:8081/actuator/health   # {"status":"UP"}
```

It uses the same Postgres, in its own `risk` schema. Its rules are in
`java/pie-risk-engine/src/main/resources/application.yml`.

The gateway trades with one client's approved amount: `PIE_TRADING_CLIENT`,
their PIE Trader email. The script sets it when you pass the owner's email.
That client must save their approved amount in the UI while the engine runs.

```bash
cd backend/pietrader-gateway
[ -f .env ] || cp .env.example .env
```

Fill in `.env`:

```
DB_PASSWORD=<same value you put in infrastructure/.env>
REDIS_PASSWORD=<same>
JWT_ISSUER_URI=http://localhost:8180/realms/pie-trader
JWT_AUDIENCE=pie-trader-api
PIE_TRADER_FRONTEND_ORIGIN=http://localhost:3000
```

Leave `ANGELONE_*` as `NA` for a local loop without the broker.

```bash
export $(grep -v '^#' .env | xargs)   # or use a tool like direnv/dotenv
mvn spring-boot:run
```

*PowerShell* (`JAVA_HOME` changes only in this window, so a global Java 8 is safe):

```powershell
cd backend\pietrader-gateway
if (-not (Test-Path .env)) { Copy-Item .env.example .env }   # then fill it in as above
Get-Content .env | ForEach-Object { if ($_ -match '^\s*([A-Z_]+)=(.*)$') { Set-Item "env:$($Matches[1])" $Matches[2].Trim() } }
$env:JAVA_HOME = 'C:\path\to\jdk-21'
.\mvnw.cmd spring-boot:run
```

Verify:

```bash
curl localhost:8080/health          # {"status":"ok"} or similar, no auth needed
curl localhost:8080/actuator/health # public — status only, no component details
curl localhost:8080/api/dashboard   # 401 — no token yet, exactly as it should be
```

## 4. Run the Python intelligence engine

It needs Python 3.11 or newer. The second install line adds the chart engine
from the repository root.

```bash
cd analytics
python -m venv .venv
source .venv/Scripts/activate      # Linux and Mac: source .venv/bin/activate
pip install -r requirements.txt
pip install -e "..[live]"
export POSTGRES_URL='postgresql://pietrader:<POSTGRES_PASSWORD>@localhost:5432/pietrader'
uvicorn app:app --host 127.0.0.1 --port 8000
```

*PowerShell:*

```powershell
cd analytics
py -3.12 -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m pip install -e "..[live]"
$env:POSTGRES_URL = 'postgresql://pietrader:<POSTGRES_PASSWORD>@localhost:5432/pietrader'
.\.venv\Scripts\python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

It creates its own tables in the `intelligence` schema.

**How a trade is found**

1. Each Angel One login sends 180 days of one-minute NIFTY candles to Python,
   then live prices.
2. `pie_trader/live/dayplan.py` decides the side. Four of the five charts (1, 3, 5,
   15 and 30 minutes) must point one way. The side can change during the day.
   The day, week and month candles and the opening are shown as confidence and
   never stop a trade.
3. `pie_trader/live/finder.py` looks for an entry on that side from 9:20. Either
   price pulled back and a 5-minute candle turned it, by a break of structure or
   a candlestick pattern (`patterns.py`), with the 3 and 1-minute charts
   agreeing. Or price came back to a fresh 15-minute order block. Price must
   have cleared the 15-minute level, and the next level must be at least three
   times as far as the stop. One trade per session.
4. `pie_trader/live/options.py` takes the strike at that 15-minute level, in the
   money, and goes deeper if the stop would risk over 10% of the price. A stop
   closer than 6% is refused. When the market moves much less than usual, it
   starts at the money. Option writers must have moved our way in the last 30
   minutes: more puts written for calls, more calls written for puts.
   On expiry day the contract that ends today is bought only as a 1:10 trade.
   The plan goes to Java on `pie.trade.plans`. The Risk Engine gives the lots
   (3 below ₹2 lakh approved, 6 from there; 10 for a 1:10 trade, which needs
   ₹3 lakh, or ₹2 lakh on expiry day) and decides. `PlayBook.java` moves
   the stop and books the profit:

   | Play | Lots | 1:1 | Then | Target |
   |---|---|---|---|---|
   | 1:3 | 3 | stop to the buying price | 1 lot at 1:2 | 2 lots at 1:3 |
   | 1:6 | 6 | stop to the buying price | 3 at 1:3, 2 at 1:5 | 1 at 1:6 |
   | 1:10 | 10 | stop to the buying price | 3 at 1:3, 5 at 1:5, 1 at 1:8 | 1 at 1:10 |

5. In the 1:6 and 1:10 plays, once half is booked, Python also watches the
   three-minute NIFTY chart. A candle that closes below the last higher low
   (calls) or above the last lower high (puts) closes the rest, through
   `pie.trade.structure`.

`curl -H "X-PIE-Key: $(sed -n 's/^PIE_ANALYTICS_KEY=//p' infrastructure/.env)" localhost:8000/plays/NIFTY` shows today's setups, why others were left
out, and how past ones ended. The owner sees the same on the dashboard. A
percentage appears only after 30 finished setups.

**Your broker login**

Open **Brokers**, save your client code, PIN and SmartAPI key, then choose
**Connect Angel One** and enter the 6-digit code. They are encrypted in the
browser and stored encrypted in `app.broker_login`; the code is never stored. The
`ANGELONE_` lines for them in the gateway's `.env` can then stay `NA`.

**Orders by hand**

On the dashboard, for the owner. If yours was set up before December 18, run
`bash scripts/setup-keycloak.sh your@email` once more for the new role, then sign
out and in. More lots than usual need a code sent by email; each one is kept in
`app.order_approval`. No approval goes past your amount or the day's loss limit.

**News, FII and DII**

Python reads headlines every ten minutes (Economic Times, Mint) and FII and DII
figures every hour. FII and DII change a setup's score. Headlines are shown and
kept, but change nothing until there is enough history to test them.

**Check a past day**

The dashboard has "Check a past day" for the owner: choose a day, and a strike if
you like. It needs the prices of that day in the database. Live days are saved by
themselves. For older ones, in the same terminal where `POSTGRES_URL` is set:

```bash
python -m pie_trader.live.past_prices 2026
```

This downloads about 160 MB a year from two public GitHub collections (NIFTY, and
21 strikes around it, from November 2021) and needs about 650 MB a year in
PostgreSQL. They are not checked against the exchange, and may not be shown to
clients without a data licence. If you loaded a year before December 18, run it
again: it adds the open interest, which the rules now need.

After loading, restart the analytics service, so that it learns from the new days: `docker restart pietrader-analytics`. The figures of every plan on
your own prices:

```bash
docker exec pietrader-analytics python -m pie_trader.live.plan_report
```

What five years showed, and why no plan is proven to make a profit: `docs/OPTION_PLAN_SELECTOR_VALIDATION.md`.

To run the engine again over every stored day, with option prices modelled from
the index and India VIX: `pie past`. One-minute candles of every live strike are
saved in `intelligence.option_candles` from the first day you connect.

FII and DII figures are entered once a day, in ₹ crore:

```bash
pie fiidii 2026-12-15 --fii=-1250 --dii 900
```

If the password contains `@`, `/`, `+` or `:`, URL-encode it here. The
PowerShell generator in Step 1 avoids those characters.

(`PYTHON_ANALYTICS_URL` in the gateway's own config already defaults to
`http://localhost:8000`, matching this.) Verify: `curl localhost:8000/health`.

If you instead run it via `docker compose up -d python-analytics`
alongside Step 1's services, note it's mapped to host port **8001**
there (`infrastructure/docker-compose.yml`) — set
`PYTHON_ANALYTICS_URL=http://localhost:8001` in the gateway's `.env` to
match if you go that route.

### Which indices are followed

`angel.watch.symbols` in the gateway's `application.properties`: NIFTY,
BANKNIFTY, FINNIFTY, MIDCPNIFTY and SENSEX (on BSE). To change the list on one
computer, set `ANGEL_WATCH_SYMBOLS=NIFTY,SENSEX` in the gateway's `.env`. After a
broker login `GET /api/broker/status` shows them under `watching`.

No strike is set anywhere. The 20 strikes on each side of the live index price are
followed and move with it; any other listed one is added when it is asked for:
`GET /api/broker/strikes?symbol=SENSEX`, then
`GET /api/broker/option?symbol=SENSEX&strike=80100CE`.
 Setups are
looked for on all five indices (`PIE_INDICES`); only NIFTY is traded, the others are watch only.

### A model for PIE Intelligence (optional)

The page answers by fixed rules. For answers in free words, install Ollama from ollama.com and run
`ollama pull llama3.2:3b` once. The page finds it by itself; nothing leaves the computer.
`PIE_AI_MODEL` in `ui/.env` chooses another one.

### Look into the database

Everything is in one PostgreSQL server:

| Database, schema | Written by | Holds |
|---|---|---|
| `pietrader`, `app` | website (`ui/`) | accounts, email codes, profiles, plans, payments, brokers, workspaces |
| `pietrader`, `public` | Java gateway | signals, executions, exits, journal |
| `pietrader`, `audit` | Java gateway | record of every decision, market days, holidays |
| `pietrader`, `history` | Java gateway | each person's broker trades |
| `pietrader`, `risk` | Risk Engine | approved amounts, decisions, daily loss |
| `pietrader`, `intelligence` | Python | candles, setups, FII/DII |
| `keycloak`, `public` | Keycloak | logins and password hashes |

Open pgAdmin at <http://localhost:5050> (`admin@pietrader.in` and your
`PGADMIN_DEFAULT_PASSWORD`). The **PIE Trader** server is in the list; it asks
for `POSTGRES_PASSWORD` once. Any other PostgreSQL tool, such as DBeaver, can use
`localhost:5432`, database `pietrader`, user `pietrader`.

`bash scripts/show-db.sh` lists every table without pgAdmin.

### Backups

`start.sh` saves all databases once a day to the folder `backups` and keeps 14 days. Copy that folder to a USB disk or your own drive now and then.

```bash
cd /e/pie_trader_system/pie-trader
bash scripts/backup.sh     # save now
bash scripts/restore.sh    # test the newest backup; your data is not touched
```

To bring one back: `bash scripts/restore.sh 2026-12-21_091500 --replace`, with everything else stopped.

### Test the backend with Postman

Run this in Git Bash after Step 2, then restart the gateway:

```bash
bash scripts/setup-keycloak.sh --postman
```

Import the two PIE Trader collections and
`postman/pie-trader-local.postman_environment.json`, and pick the environment
**PIE Trader local**. It sets the local addresses, so the collections need no
editing, and a login that lasts 8 hours. Run the line again for a new one.

Swagger works with the same login: open <http://localhost:8080/swagger-ui.html>,
click **Authorize**, and paste the `access_token` value from that file. Then run
`POST /api/broker/login` with `clientCode`, `pin` and a fresh `totp`. The gateway
keeps Angel One's token and uses it for every later broker call. The PIN is not
saved. `ANGELONE_API_KEY` must be set in the gateway's `.env`.

To use an OTP instead, open the `loginPage` address from `GET /api/broker/status`,
log in there by mobile number, client ID or TOTP, then send the whole address the
browser ends on as `loginPageAddress` in `POST /api/broker/login`. It holds your
session, so do not share it. The API key must be the one from that same app.

`/api/risk` needs an approved amount. Save it in the UI, or:

```bash
KEY=$(sed -n 's/^PIE_RISK_KEY=//p' infrastructure/.env)
WHO=$(sed -n 's/^PIE_TRADING_CLIENT=//p' backend/pietrader-gateway/.env)
curl -X PUT "localhost:8081/api/risk/clients/$WHO/approval" -H "X-Risk-Key: $KEY" \
  -H "Content-Type: application/json" -d '{"approvedInr":200000}'
```

## 5. Configure and run `ui/`

```bash
cd ui
npm install
cp .env.example .env
```

Fill in `.env`:

```
PIE_SESSION_SECRET=<same value you generated in Step 1>
CUSTOM_OIDC_NAME=Keycloak
CUSTOM_OIDC_CLIENT_ID=pie-trader-web
CUSTOM_OIDC_CLIENT_SECRET=<the client secret from Step 2.3>
CUSTOM_OIDC_AUTH_URL=http://localhost:8180/realms/pie-trader/protocol/openid-connect/auth
CUSTOM_OIDC_TOKEN_URL=http://localhost:8180/realms/pie-trader/protocol/openid-connect/token
CUSTOM_OIDC_USERINFO_URL=http://localhost:8180/realms/pie-trader/protocol/openid-connect/userinfo
PIE_GENAI_PLATFORM_URL=http://localhost:8010
```

*PowerShell:* use `npm.cmd install`, `Copy-Item .env.example .env` and
`npm.cmd run dev`.

```bash
npm run dev
```

Open `http://localhost:3000`. Verify:

```bash
curl localhost:3000/api/health
curl localhost:3000/api/auth/options     # both should be true
```

Open `http://localhost:3000`. A new visitor sees **Register** first.

**How a new user joins**

1. **Register** on the PIE Trader page: name, email, mobile and a password.
2. Enter the **6-digit code** from the email. It works for 5 minutes; **Resend
   code** sends a new one. Three wrong codes cancel a code, and an account that
   is not verified within 24 hours is suspended. Locally, mail lands at
   `http://localhost:8025`; for real inboxes fill `SMTP_*` in
   `infrastructure/.env` and run `scripts/setup-keycloak.sh` again.
3. **Sign in**. Keycloak checks the password on its own page, then returns.
   Three wrong passwords suspend the account for 30 minutes. Signing in without
   having entered a code only leads to the code page.
4. Choose the free **Demo** plan, then **connect a broker** or skip. The
   dashboard opens. Only after the broker is connected does it ask for the
   trading limits: approved amount, **Scalping** or **Full plan**, and the most
   trades in a day. The Risk Engine enforces them.
5. After 30 days the plans page returns. Data is kept.

**Sessions.** The browser holds one HttpOnly cookie. Keycloak's access and
refresh tokens stay on the server, one set per device, and each refresh token
works once.

**Payments** are built but off. To switch them on later: set a price in
`ui/server/subscription/plans.ts`, the `RAZORPAY_*` keys and
`PIE_PAYMENTS_ENABLED=true` in `ui/.env`, and a Razorpay webhook for
`payment.captured` to `/api/payments/razorpay/webhook`.

**Broker connections.** Each trader signs in at Angel One itself, so PIE Trader
never sees the PIN. Set it up once:

1. Create an app at `smartapi.angelone.in` with this redirect URL:
   `http://localhost:3000/api/brokers/angel/callback`
2. Put its API key in `ui/.env` as `ANGEL_PUBLISHER_API_KEY`, with
   `ANGEL_PUBLIC_IP`, and restart the UI.
3. In PIE Trader: **Brokers → Sign in at Angel One**.
   Angel One's page lets you choose mobile OTP, client ID or TOTP, then asks for your PIN. It ends the
   connection daily, so sign in again each trading day.

Tokens are stored encrypted with `PIE_VAULT_KEY`. Prices come from each trader's
own account and are shown only to them. There is no order call in this code.

The platform owner can also connect through the Java gateway with a 6-digit
code (Brokers tab), using the `ANGELONE_*` values in the gateway's `.env`.

The owner's pages show live values. Everyone else sees a real market day that is
at least 30 days old.
Orders are paper only. `PIE_DEMO_MODE` in
`ui/.env` allows paper orders on those samples for a demo.

### Who can use PIE Trader

The owner decides on the **Admin** page. The rules are in Java, in
`com.pietrader.access`, and are kept in the `access` schema with a log of every change.

| Choice | Meaning |
|---|---|
| **Anyone can register** | Off: only people on the list |
| **Testing is over** | Off: only people with **Broker** ticked may connect a broker account |
| **Role** (User, Developer, QA) | A tag for now. It opens nothing by itself |
| **Remove** | Ends their sign-in at once; their data is kept |

Without a broker account a user can look at everything, but not trade. The owner's
own broker tools, prices and past-day checks are never shown to anybody else.

### Let others open it from your computer

Free, with no domain and no server. Your computer must stay on.

1. Register and make yourself the owner first (`bash scripts/setup-keycloak.sh your@email`).
2. Install [Tailscale](https://tailscale.com/download), sign in, and connect.
3. Open Docker Desktop. Then open Git Bash with **Run as administrator**:

   ```bash
   bash scripts/share.sh on
   ```

   The first time, Tailscale may print a link to switch Funnel on. Open it and agree.
4. When it prints **SHARED at**, start the rest in a second Git Bash window:
   `bash scripts/start.sh`. Stop it first if it was already running.
5. Send the printed `https://….ts.net` address to others.
   A new address can take ten minutes to work everywhere.

`Ctrl+C` stops sharing. `bash scripts/share.sh off` goes back to `localhost:3000`.
To connect broker accounts at the shared address, add
`https://<your address>/api/brokers/angel/callback` as a redirect URL in SmartAPI.
Only the website and the sign-in pages can be reached: not the databases, Keycloak's
admin side, Java or Python.

## 6. Run `pie-genai-platform` (separate repo)

```bash
cd ../pie-genai-platform
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
pytest -q                 # run before filling in .env
cp .env.example .env
```

*PowerShell:*

```powershell
cd ..\pie-genai-platform
py -3.12 -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python -m pytest -q
Copy-Item .env.example .env
```

Fill in `.env` with the client from Step 2, item 6:

```
PIE_TRADER_GATEWAY_URL=http://localhost:8080
PIE_TRADER_TOKEN_URL=http://localhost:8180/realms/pie-trader/protocol/openid-connect/token
PIE_TRADER_CLIENT_ID=pie-genai-service
PIE_TRADER_CLIENT_SECRET=<the client secret from Step 2.6>
```

It then fetches and renews its own access token; you never paste one.

Its default model provider is Ollama (self-hosted, no API key). If you
have [Ollama](https://ollama.com) installed locally:

```bash
ollama serve &
ollama pull llama3.1   # or whatever OLLAMA_MODEL you set in .env
```

Otherwise leave it running — the platform fails every model call
honestly (never a fabricated answer) rather than requiring Ollama to
exist just to boot.

Start it on port **8010**, because `analytics/` already uses 8000:

```bash
uvicorn pie_genai.api.app:app --port 8010
```

*PowerShell:* `.\.venv\Scripts\python -m uvicorn pie_genai.api.app:app --port 8010`

Keep it on localhost (the default). It has no login of its own yet, so anyone
who can reach it can read your positions.

Verify, then repeat the second call after 6 minutes. It should still work,
which proves the 5-minute token was renewed:

```bash
curl localhost:8010/api/v1/health
curl localhost:8010/api/v1/integrations/pie-trader/risk
```

| Second call answers | Meaning |
|---|---|
| `200` | Login works |
| `503` mentioning `invalid_client` | Wrong client secret in `.env` |
| `503` mentioning `401` | Audience mapper missing, or `JWT_ISSUER_URI` differs |
| `503` mentioning `403` | `trader.read` or the permissions mapper is missing |

The "PIE GenAI Platform (Self-Hosted)"
option in the Experience Coach chat (and `GET /api/ai/platform-chat/health`)
now talks to this real service — see `server/ai/pieGenAiPlatformBridge.ts`.

## 7. End-to-end verification checklist

Run every automated test first. All three must pass:

```bash
(cd backend/pietrader-gateway && mvn test)
(cd ui && PIE_TEST_DATABASE_URL='postgresql://pietrader:<POSTGRES_PASSWORD>@localhost:5432/postgres' npm test)
(cd ../pie-genai-platform && pytest -q)
```


- [ ] `curl localhost:8080/actuator/health` → `200`, public, no token
- [ ] `curl localhost:8080/api/dashboard` → `401`, no token
- [ ] Log in via `ui/`'s Keycloak option, then `curl` the gateway's
      `/api/dashboard` with `Authorization: Bearer <token from Keycloak>`
      → `200` if your user has `trader.read` assigned (Step 2.2)
- [ ] In the UI: **Brokers → Backend & Architecture → Probe All Backends**
      → the Java gateway shows as reachable
- [ ] `curl localhost:8010/api/v1/health` → `{"status":"ok"}`
- [ ] `curl localhost:8010/api/v1/integrations/pie-trader/risk` → `200`, and again after 6 minutes

If any of these instead show a fallback to local data or a 401/403, that's
the system behaving correctly and honestly — not a bug — when a token,
permission, or an upstream service is missing. See each PR under
`qa/` (`qa/keycloak-jwt-integration-report.md` especially) for exactly
what's been proven end to end versus what still needs a live check.

## Kubernetes — not part of local setup

`deploy/k8s/risk-engine/` is a complete, schema-validated Kubernetes
manifest set (Namespace, ConfigMap, Secret template, Deployment,
Service, HPA, PodDisruptionBudget, NetworkPolicy) for a **different**
Java module — `java/pie-risk-engine` — not `backend/pietrader-gateway`
covered above. See `deploy/README.md`, which already says this plainly:

> **Kubernetes — readiness, not yet deployment.** These have been
> schema-validated... but never applied to a real cluster — no
> Kubernetes cluster exists in the environment these were written in.

In short:
- You do **not** need Kubernetes, `kubectl`, or a cluster to run
  anything described in this document.
- These manifests exist to prove the *shape* of a future production
  deployment for the risk engine is ready, not because local
  development needs them.
- `deploy/compose/` is the real way to run `java/pie-risk-engine`
  locally, documented in `deploy/README.md`, with the same
  Docker-Compose-first philosophy as this document.
- If you ever do apply these manifests to a real cluster, `deploy/README.md`
  lists exactly what to replace first (the image tag, the secrets, the
  DB/Redis hosts) — nothing here has been exercised against a live
  cluster.

## Known gaps in this setup (reported honestly, not hidden)

- The PowerShell blocks have not been run on a real machine. The setup script,
  registration, sign-in and token renewal were tested on a real Keycloak 26.0.8;
  Angel One and the Java gateway were not.
- The gateway has no `Dockerfile`, so `docker compose --profile app` cannot
  build it. Run it with Maven as in Step 3.
- `infrastructure/docker-compose.yml`'s `python-analytics` service had
  no `Dockerfile` until this change (added one) — if you were already
  running it a different way, nothing changes for you.
- `analytics/`'s own quick-start (`uvicorn app:app --port 8000`) and
  `infrastructure/docker-compose.yml`'s container port (`8001`) are
  genuinely two different defaults — not a typo, see the port-clash
  note in Step 4.
