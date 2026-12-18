# Put PIE Trader on a server

One server runs everything: the website, sign-in, both Java services, Python and
the databases. Only ports 80 and 443 are open to the internet. Trading stays on
paper.

Render and similar platforms do not fit: Angel One accepts API orders only from
a fixed IP address registered with it, and PIE Trader is nine programs that run
all the time.

## Before you start

- A server in India with **8 GB memory, 2 CPUs or more, 80 GB disk, Ubuntu 24.04**
  and its own fixed IPv4 address. 4 GB is not enough.
- A domain you own. Two more names are needed under it: `auth` and `www`.
- A mailbox that can send: for Gmail, an app password.
- The repositories made private, and a **new** SmartAPI key and PIN, if the old
  ones were ever visible in a screenshot or a file.

## 1. Point the domain to the server

At your domain provider, add three A records with the server's IP address:
`@`, `www` and `auth`. Check from your computer; each must show that address:

```bash
nslookup pietrader.in
nslookup auth.pietrader.in
```

## 2. Prepare the server

```bash
ssh root@SERVER_IP
apt update && apt -y upgrade && apt -y install git curl ufw
curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
timedatectl set-timezone Asia/Kolkata
```

## 3. Get the code

For a private repository the server needs its own read-only key:

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

On GitHub open the repository, **Settings > Deploy keys > Add deploy key**, paste
that line and leave "Allow write access" off. Then:

```bash
git clone -b feature/local-setup-genai-login git@github.com:vipin752/pie-trader.git
cd pie-trader
```

## 4. Settings

```bash
cp deploy/server/.env.example deploy/server/.env
nano deploy/server/.env
```

Fill in `DOMAIN`, `PIE_ADMIN_EMAIL` (your own email) and the `SMTP_` lines.
Every other password is made by the next step.

## 5. Start

```bash
bash scripts/setup-keycloak.sh --server
```

The first time takes about ten minutes. Then open `https://your-domain`, create
your account and enter the code from your email. Make yourself the owner, then
choose on the dashboard, under **Who can use PIE Trader**, whether anyone can register:

```bash
bash scripts/setup-keycloak.sh --server you@example.com
```

Sign out and in again. Keycloak asks you to set up an authenticator app.

## 6. Connect Angel One

1. In SmartAPI, set the app's primary IP to the server's address. It is also in
   `deploy/server/gateway.env` as `ANGELONE_PUBLIC_IP`.
2. In PIE Trader open **Brokers**, save your client code, PIN and SmartAPI key,
   choose **Connect Angel One** and enter the code from your authenticator app.
   Connect again each trading day.

## 7. Past prices, if you want "Check a past day"

```bash
cd deploy/server
docker compose exec analytics python -m pie_trader.live.past_prices 2026
```

## 8. Keep a safe copy

Copy these to your own computer, and keep them private:

- `deploy/server/.env`, `ui.env` and `gateway.env`. Without `PIE_VAULT_KEY` in
  `ui.env` the saved broker details cannot be opened again.
- `deploy/server/backups/`: every night's copy of all databases, 14 days.

```bash
scp -r root@SERVER_IP:pie-trader/deploy/server ./pie-server-copy
```

## Every day

| What | Command, in `pie-trader/` |
|---|---|
| New version | `bash scripts/deploy.sh` |
| Is everything running? | `cd deploy/server && docker compose ps` |
| What went wrong? | `cd deploy/server && docker compose logs --tail 100 gateway` (or `frontend`, `analytics`, `risk-engine`, `keycloak`, `caddy`) |
| Restart | `cd deploy/server && docker compose restart` |
| Put a backup back | stop everything but postgres, then `gunzip -c backups/pie-DATE.sql.gz \| docker exec -i pietrader-postgres psql -U pietrader -d postgres` |

**If the page does not open:** `docker compose logs caddy`. Nearly always a domain
record does not point to the server yet.

## Before other people use it

- Prices from your broker and the loaded past prices may not be shown to others
  without a data licence. Only the owner sees them.
- FII and DII figures come from a source that is free for personal,
  non-commercial use only.
- Real orders stay off until they are tested and the exchange's rules for API
  trading are met. NSE limited fixed-IP access to "tech-savvy retail investors"
  in November 2026: ask Angel One whether your account qualifies.
