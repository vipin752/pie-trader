#!/usr/bin/env bash
# Lets other people open the PIE Trader on this computer in their own browser,
# over a free https address from Tailscale Funnel.
#
#   bash scripts/share.sh on    start; keep the window open
#   bash scripts/share.sh off   back to this computer only
#
# On Windows, run it in Git Bash opened with "Run as administrator".
# Only the website and the sign-in pages can be reached. The owner chooses
# on the Admin page whether anyone can register, or only invited people.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INFRA_ENV="$ROOT/infrastructure/.env"
UI_ENV="$ROOT/ui/.env"
PORT=3300 # not 3000, so that "npm run dev" is never shared

fail() { printf '\nSTOPPED: %s\n' "$1" >&2; exit 1; }
value() { sed -n "s/^$2=//p" "$1" | tr -d '\r"\\'"'" | tail -1; }
set_env() { # FILE KEY VALUE; an empty value removes the line
  local tmp
  tmp="$(mktemp)"
  tr -d '\r' <"$1" | grep -v "^$2=" >"$tmp" || true
  [ -z "$3" ] || printf '%s=%s\n' "$2" "$3" >>"$tmp"
  cat "$tmp" >"$1"
  rm -f "$tmp"
}

[ -f "$INFRA_ENV" ] && [ -f "$UI_ENV" ] || fail "Set up this computer first: docs/LOCAL_SETUP.md"
TS="$(command -v tailscale || true)"
[ -n "$TS" ] || TS="/c/Program Files/Tailscale/tailscale.exe"

case "${1:-}" in
on)
  [ -x "$TS" ] || fail "Install Tailscale from https://tailscale.com/download and sign in."
  NAME="$("$TS" status --json 2>/dev/null | node -e '
    const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (s.BackendState === "Running") process.stdout.write((s.Self.DNSName || "").replace(/\.$/, ""));' || true)"
  [ -n "$NAME" ] || fail "Tailscale is not connected. Open it, sign in, and try again."
  OWNER="$(value "$ROOT/backend/pietrader-gateway/.env" PIE_TRADING_CLIENT)"
  [ -n "$OWNER" ] || fail "Register yourself at http://localhost:3000 first, then run: bash scripts/setup-keycloak.sh your@email"
  set_env "$INFRA_ENV" PIE_PUBLIC_URL "https://$NAME"
  bash "$ROOT/scripts/setup-keycloak.sh"
  cd "$ROOT/ui"
  [ -d node_modules ] || npm install --no-save
  npm run build
  "$TS" funnel --bg --yes $PORT || fail "Tailscale refused. On Windows, open Git Bash with 'Run as administrator' and run this again."
  trap '"$TS" funnel --https=443 off >/dev/null 2>&1 || echo "Run: bash scripts/share.sh off"; echo "Sharing stopped."' EXIT
  trap 'exit 130' INT TERM
  [ -n "$(value "$INFRA_ENV" SMTP_HOST)" ] || printf '\nNOTE: real email is not set up. Codes arrive only at http://localhost:8025, so you must pass them on.\n'
  cat <<TEXT

SHARED at   https://$NAME
Sign in as  $OWNER
Anyone with the address can register. Change that, or remove
people, on the Admin page.
Now start the rest in a second window: bash scripts/start.sh
(already running? Ctrl+C there and start it again)
Keep this window open. Ctrl+C stops sharing.

TEXT
  NODE_ENV=production HOST=127.0.0.1 PORT=$PORT node server.js
  ;;
off)
  if [ -x "$TS" ]; then "$TS" funnel --https=443 off >/dev/null 2>&1 || true; fi
  set_env "$INFRA_ENV" PIE_PUBLIC_URL ''
  bash "$ROOT/scripts/setup-keycloak.sh"
  echo "Not shared any more. Restart the Java gateway."
  ;;
*) fail "Use: bash scripts/share.sh on   or   bash scripts/share.sh off" ;;
esac
