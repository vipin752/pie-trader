# Security, operation and release: where we are

19 December 2026. The tasks are in `CHECKPOINTS.md`.

**Release: not ready for live orders, and not ready for a public launch. Ready to start the paper test on Monday 21 December.**

## 1. Security

| Subject | State | Evidence |
|---|---|---|
| Sign-in | Keycloak, emailed code, authenticator for the owner, short sessions that end at once when access ends | `LOGIN-1` to `9`, `SESSION-1` |
| Session recovery | Internet away, website or gateway restarted, session ended: the page says so and comes back | Privacy run in the browser |
| Who may open what | Every gateway route is named with its permission; anything not named is refused | `SecurityConfigTest` |
| Broker login | Encrypted with a key outside the database, shown masked | `VAULT-1`, `BROKER-LOGIN` |
| Record | Cannot be changed or emptied, also not by a program fault | `PaperTestTest` |
| Packages | No known weakness in the website's and Python's packages on 19 December | `npm audit`, `pip-audit`. Java: not checked |

**Found and repaired today**

1. Every signed-in member could get the owner's trade card and prices through an old test route, and the gateway gave positions, journal and risk to the permission that every member has.
   The old routes are gone, and those addresses now need the owner's permission.
2. PostgreSQL, Redis, Kafka and the Kafka page answered to every device on the same Wi-Fi; Kafka has no password, so a stranger could have sent a trade plan. They now answer to this computer only.
3. Every timed job shared one thread, so a slow answer could delay the check of a stop. There are eight now.
4. Alerts went to a message topic that nobody read. They are kept and emailed now.

**Open**

| What | Why it matters | Who |
|---|---|---|
| Review by somebody who did not build it | The builder misses his own faults | Owner |
| An old client code in the git history | Visible to whoever gets the code. Remove before sharing it | Owner's yes |
| ZooKeeper, the gateway and the website still answer on the Wi-Fi | The last two ask for a login. ZooKeeper does not; it closes with the move to the server | Server step |
| Encryption of the disk | Trades and logins are on it | Owner: BitLocker; later the server |
| Java packages | Not checked against known weaknesses | Next |

## 2. Operation

| Subject | State |
|---|---|
| Alerts | Email within about 30 seconds, at most one every five minutes: no broker at 9:05, feed lost, charts behind, open trade without a price, sale refused, position and Risk Engine differ, Risk Engine or gateway silent |
| Health | Page for owner, Developer and QA, without money or prices |
| Backup | Once a day with `start.sh`, 14 days, each file read back after writing. **On the same computer**: copy the folder `backups` elsewhere |
| Restore | `bash scripts/restore.sh` tests the newest one; with `--replace` it brings it back and saves the present state first |
| Server | None. With the laptop off, stops are not watched and nobody is told |

## 3. Test results of this version

| Suite | Result |
|---|---|
| Python intelligence | 279 passed, 3 skipped |
| Python analytics | 97 passed |
| Java gateway | 469 run, 0 failed, 3 skipped |
| Java Risk Engine | 30 run, 0 failed |
| Website | 90 passed, types clean |
| Browser, all pages at three sizes, owner, member and Developer | No page failed, no server error. Angel One and Kafka were stand-ins |

## 4. Before live orders can even be discussed

1. Ten full sessions and no failed check (`PAPER_TEST.md`).
2. P0-6, P0-7 and P0-8 for real orders: filled quantity, the broker's order book, lost answers.
3. A server with alerts that work when it is down.
4. A security review by somebody else, and a SEBI lawyer's answer.
5. The owner's written yes, with the amount. Never by GenAI and never by an update.

The research so far shows no advantage of the rules beyond chance (`CHECKPOINTS.md`, last part). The paper test can show that the system works. Whether it should trade real money is another question.
