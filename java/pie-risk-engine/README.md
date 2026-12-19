# pie-risk-engine

Decides on every order, paper or live. Nothing else in PIE Trader holds a loss limit.

- **Approved amount.** A client approves an amount in the UI. No approval, no trade.
- **Daily loss limit.** 10% of the approved amount below ₹1 lakh, 5% from ₹1 lakh. **Weekly:** 5%, never below one day's limit.
  Finished trades count after charges.
  Open trades count with their full stop-loss, across all indices.
- **Per trade.** At least 1:3 risk to reward, a stop at most 10% below the entry, 3, 6 or 10 lots,
  one trade per index in each session, only 1:10 on expiry day,
  and the cost must fit in what is left of the approved amount.
- **Per day.** 3 trades, 2 losses in a row, 15 minutes' pause on an index after a loss. Here a loss is the result before charges.

The numbers are in `src/main/resources/application.yml`. Every decision is kept
in `risk.risk_decision_log`. Callers need the `X-Risk-Key` header.

| Call | Purpose |
|---|---|
| `PUT /api/risk/clients/{id}/approval` | Set the approved amount |
| `GET /api/risk/clients/{id}/today` | Limit, result and open risk today |
| `POST /api/risk/decision` | Ask before an order; approval reserves its cost and risk |
| `POST /api/risk/trades/{id}/close` | Report the result, once |

## Run and test

Run it with Docker as in `docs/LOCAL_SETUP.md`, Step 3. `mvn verify` runs the
tests on a real Postgres: in Docker, or the one in `PIE_TEST_DB_URL`.

## Why Java 25, and the rest of the stack it anchors

- **Java 25 LTS** (released Sept 2025, first LTS after 21) — installed and
  confirmed in this environment (`openjdk 25.0.5.0.3`). Run `apt-get install
  openjdk-25-jdk-headless` to match this environment exactly.
- **Spring Boot 4.1.2** — latest stable on Maven Central as of 2026-11-16
  (4.2.0 is still RC). Spring Boot 4 runs on Spring Framework 7 / Jakarta
  EE; fully supports Java 25.
- **Maven**, not Gradle, for this module: Gradle 8.14 (installed here) can
  target a Java 25 toolchain but running Gradle *itself* on 25 is the kind
  of cross-version friction not worth fighting before Phase 1 validation
  even exists. Maven invoked directly under `JAVA_HOME=java-25` has no such
  friction. Revisit if the team prefers Gradle once there are multiple
  modules worth a version catalog.
- See `docs/ARCHITECTURE.md` §13 for the rest of the stack (Kafka, Redis,
  Postgres, Next.js) and the Python/AI side, all re-grounded against this
  Java version.
