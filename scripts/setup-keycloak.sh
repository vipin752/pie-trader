#!/usr/bin/env bash
# Sets up the local databases, Keycloak and email settings for PIE Trader. Safe
# to run again: it keeps existing data, users, roles and client secrets.
#
#   bash scripts/setup-keycloak.sh [--postman] [username-or-email of the platform owner]
#   bash scripts/setup-keycloak.sh --server [email of the platform owner]
#
# --server sets up a public server from deploy/server/.env; see docs/DEPLOY.md.
#
# --postman adds a login for Postman with every gateway role, for this computer
# only, and writes postman/pie-trader-local.postman_environment.json to import.
# Its token lasts 8 hours; run this again for a new one. Never use it on a server.
#
# The owner gets the broker and manual order roles on top of trader.read. Give
# them to nobody else.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash would rewrite the /opt/... paths

KEYCLOAK=pie-trader-keycloak
REALM=pie-trader
POSTMAN=
SERVER=
[ "${1:-}" != --postman ] || { POSTMAN=1; shift; }
[ "${1:-}" != --server ] || { SERVER=1; shift; }
OWNER="${1:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INFRA="$ROOT/infrastructure"
UI_ENV="$ROOT/ui/.env"
GATEWAY_ENV="$ROOT/backend/pietrader-gateway/.env"
Q='"'
if [ -n "$SERVER" ]; then
  INFRA="$ROOT/deploy/server"
  UI_ENV="$INFRA/ui.env"
  GATEWAY_ENV="$INFRA/gateway.env"
  Q="'" # Docker would read a $ inside double quotes
  umask 077
fi
GENAI_ENV="$ROOT/../pie-genai-platform/.env"

say() { printf '\n== %s\n' "$1"; }
fail() { printf '\nSTOPPED: %s\n' "$1" >&2; exit 1; }
kc() { docker exec -i "$KEYCLOAK" /opt/keycloak/bin/kcadm.sh "$@" | tr -d '\r'; }
client_id() { kc get clients -r "$REALM" -q "clientId=$1" --fields id --format csv --noquotes; }

# set_env FILE KEY VALUE [QUOTE]: replaces the line, or adds it
set_env() {
  local tmp
  tmp="$(mktemp)"
  tr -d '\r' <"$1" | grep -v "^$2=" >"$tmp" || true
  printf '%s=%s%s%s\n' "$2" "${4-$Q}" "$3" "${4-$Q}" >>"$tmp"
  cat "$tmp" >"$1"
  rm -f "$tmp"
}

unset_env() { # FILE KEY
  local tmp
  tmp="$(mktemp)"
  grep -v "^$2=" "$1" >"$tmp" || true
  cat "$tmp" >"$1"
  rm -f "$tmp"
}

docker info >/dev/null 2>&1 || fail "Docker is not running. Open Docker Desktop and try again."

INFRA_ENV="$INFRA/.env"
if [ -n "$SERVER" ]; then
  [ -f "$INFRA_ENV" ] || fail "deploy/server/.env is missing. Copy .env.example there and fill it in. See docs/DEPLOY.md"
  touch "$UI_ENV" "$GATEWAY_ENV"
  chmod 600 "$INFRA_ENV" "$UI_ENV" "$GATEWAY_ENV"
else
  [ -f "$INFRA_ENV" ] || fail "infrastructure/.env is missing. See step 1 in docs/LOCAL_SETUP.md"
  [ -f "$UI_ENV" ] || cp "$ROOT/ui/.env.example" "$UI_ENV"
  [ -f "$GATEWAY_ENV" ] || cp "$GATEWAY_ENV.example" "$GATEWAY_ENV"
fi
infra() { sed -n "s/^$1=//p" "$INFRA_ENV" | tr -d '\r"\\'"'" | tail -1; }
compose() { (cd "$INFRA" && docker compose "$@"); }
# db_user NAME PASSWORD_KEY: a login for one program only, with its password in infrastructure/.env
db_user() {
  local password
  password="$(infra "$2")"
  if [ -z "$password" ]; then
    password="$(openssl rand -hex 24)"
    set_env "$INFRA_ENV" "$2" "$password" ''
  fi
  psql <<SQL
SELECT 'CREATE ROLE $1 LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$1') \\gexec
ALTER ROLE $1 PASSWORD '$password';
SQL
}
psql() { docker exec -i pietrader-postgres psql -U pietrader -d pietrader -q -v ON_ERROR_STOP=1 >/dev/null; }

say "PostgreSQL: databases for Keycloak and the website"
APP_URL=http://localhost:3000
AUTH_URL=http://localhost:8180
LOCAL_AUTH="$AUTH_URL"
PUBLIC_URL="$(infra PIE_PUBLIC_URL)" # written by scripts/share.sh
[ -z "$SERVER" ] || PUBLIC_URL=
if [ -n "$PUBLIC_URL" ]; then
  [[ "$PUBLIC_URL" =~ ^https://[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || fail "PIE_PUBLIC_URL in infrastructure/.env is not an https address"
  APP_URL="$PUBLIC_URL"
  AUTH_URL="$PUBLIC_URL"
  set_env "$INFRA_ENV" KC_HOSTNAME "$PUBLIC_URL" ''
  set_env "$INFRA_ENV" KC_HOSTNAME_BACKCHANNEL_DYNAMIC true ''
  set_env "$INFRA_ENV" KC_PROXY_HEADERS xforwarded ''
elif [ -z "$SERVER" ]; then
  for name in KC_HOSTNAME KC_HOSTNAME_BACKCHANNEL_DYNAMIC KC_PROXY_HEADERS; do unset_env "$INFRA_ENV" $name; done
fi
if [ -n "$SERVER" ]; then
  DOMAIN="$(infra DOMAIN)"
  [[ "$DOMAIN" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || fail "Set DOMAIN in deploy/server/.env, such as pietrader.in"
  [ -n "$(infra SMTP_USER)" ] || fail "Set SMTP_USER and SMTP_PASSWORD in deploy/server/.env. Sign-up and approvals need email."
  APP_URL="https://$DOMAIN"
  AUTH_URL="https://auth.$DOMAIN"
  for name in POSTGRES_PASSWORD REDIS_PASSWORD KC_ADMIN_PASSWORD; do
    [ -n "$(infra $name)" ] || set_env "$INFRA_ENV" $name "$(openssl rand -hex 24)" ''
  done
  KC_ADMIN_PASSWORD="$(infra KC_ADMIN_PASSWORD)"
  compose up -d --wait postgres
else
  compose up -d --wait postgres mailpit
fi
db_user keycloak KEYCLOAK_DB_PASSWORD
db_user pie_app PIE_APP_DB_PASSWORD
psql <<'SQL'
SELECT 'CREATE DATABASE keycloak OWNER keycloak' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'keycloak') \gexec
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION pie_app;
SQL
[ -n "$SERVER" ] || set_env "$UI_ENV" DATABASE_URL "postgresql://pie_app:$(infra PIE_APP_DB_PASSWORD)@localhost:5432/pietrader"

grep -qE '^PIE_SESSION_SECRET=["'"'"']?[^"'"'"']{16}' "$UI_ENV" || set_env "$UI_ENV" PIE_SESSION_SECRET "$(openssl rand -hex 32)"

say "Starting Keycloak"
# Before December 2026 Keycloak kept its users inside its own container.
if docker inspect -f '{{json .Config.Env}}' "$KEYCLOAK" 2>/dev/null | grep -q . &&
  ! docker inspect -f '{{json .Config.Env}}' "$KEYCLOAK" | grep -q KC_DB=postgres; then
  docker stop "$KEYCLOAK" >/dev/null
  docker rename "$KEYCLOAK" "$KEYCLOAK-old"
  echo "Keycloak now uses PostgreSQL. Its old container is kept as $KEYCLOAK-old. Register again in PIE Trader."
fi
compose up -d keycloak

say "Waiting for Keycloak"
ready=
for _ in $(seq 60); do
  if kc config credentials --server http://localhost:8080 --realm master \
    --user admin --password "${KC_ADMIN_PASSWORD:-admin}" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 3
done
[ -n "$ready" ] || fail "Could not log in to Keycloak as admin. If you changed its password, run: KC_ADMIN_PASSWORD=... bash scripts/setup-keycloak.sh"

# Real email if SMTP_HOST is set in infrastructure/.env, otherwise the local inbox
SMTP_HOST="$(infra SMTP_HOST)"
if [ -n "$SMTP_HOST" ]; then
  SMTP_PORT="$(infra SMTP_PORT)"; SMTP_PORT="${SMTP_PORT:-587}"
  SMTP_USER="$(infra SMTP_USER)"
  SMTP_FROM="$(infra SMTP_FROM)"; SMTP_FROM="${SMTP_FROM:-$SMTP_USER}"
  SMTP_PASSWORD="$(infra SMTP_PASSWORD)"
  [ -n "$SMTP_USER" ] && [ -n "$SMTP_PASSWORD" ] || fail "Set SMTP_USER and SMTP_PASSWORD in infrastructure/.env"
  SSL=false; STARTTLS=true
  [ "$SMTP_PORT" != 465 ] || { SSL=true; STARTTLS=false; }
  # Google shows its app passwords in groups of four; the spaces are not part of it
  [ "$SMTP_HOST" != smtp.gmail.com ] || SMTP_PASSWORD="${SMTP_PASSWORD// /}"
  MAIL="{ \"host\": \"$SMTP_HOST\", \"port\": \"$SMTP_PORT\", \"from\": \"$SMTP_FROM\", \"fromDisplayName\": \"PIE Trader\", \"auth\": \"true\", \"user\": \"$SMTP_USER\", \"password\": \"$SMTP_PASSWORD\", \"ssl\": \"$SSL\", \"starttls\": \"$STARTTLS\" }"
  INBOX="Emails are sent through $SMTP_HOST"
else
  MAIL='{ "host": "mailpit", "port": "1025", "from": "no-reply@pietrader.in", "fromDisplayName": "PIE Trader", "auth": "false", "ssl": "false", "starttls": "false" }'
  SMTP_HOST=localhost SMTP_PORT=1025 SMTP_USER='' SMTP_PASSWORD='' SMTP_FROM=no-reply@pietrader.in
  INBOX='Emails arrive at http://localhost:8025, not in real inboxes'
fi
for name in HOST PORT USER PASSWORD FROM; do
  value="SMTP_$name"
  set_env "$UI_ENV" "$value" "${!value}"
done

say "Realm"
kc get "realms/$REALM" >/dev/null 2>&1 || kc create realms -s "realm=$REALM" -s enabled=true
kc update "realms/$REALM" -f - <<JSON
{
  "displayName": "PIE Trader",
  "registrationAllowed": false,
  "registrationEmailAsUsername": true,
  "loginWithEmailAllowed": true,
  "duplicateEmailsAllowed": false,
  "verifyEmail": false,
  "resetPasswordAllowed": true,
  "bruteForceProtected": true,
  "permanentLockout": false,
  "failureFactor": 3,
  "waitIncrementSeconds": 1800,
  "maxFailureWaitSeconds": 1800,
  "minimumQuickLoginWaitSeconds": 60,
  "maxDeltaTimeSeconds": 43200,
  "passwordPolicy": "length(12) and notUsername(undefined) and notEmail(undefined)",
  "accessTokenLifespan": 300,
  "revokeRefreshToken": true,
  "refreshTokenMaxReuse": 0,
  "loginTheme": "pie-trader",
  "emailTheme": "pie-trader",
  "smtpServer": $MAIL
}
JSON

say "API client and roles"
[ -n "$(client_id pie-trader-api)" ] || kc create clients -r "$REALM" -s clientId=pie-trader-api -s publicClient=true \
  -s standardFlowEnabled=false -s directAccessGrantsEnabled=false
API="$(client_id pie-trader-api)"
for role in trader.read trader.execute trader.manual trader.squareoff trader.admin trader.ops access.check; do
  kc get "clients/$API/roles/$role" -r "$REALM" >/dev/null 2>&1 || kc create "clients/$API/roles" -r "$REALM" -s "name=$role"
done

# add_mappers CLIENT_UUID: the two claims the gateway checks
add_mappers() {
  local have
  have="$(kc get "clients/$1/protocol-mappers/models" -r "$REALM" --fields protocolMapper)"
  case "$have" in *oidc-audience-mapper*) ;; *) kc create "clients/$1/protocol-mappers/models" -r "$REALM" -f - <<'JSON'
{ "name": "api-audience", "protocol": "openid-connect", "protocolMapper": "oidc-audience-mapper",
  "config": { "included.client.audience": "pie-trader-api", "access.token.claim": "true", "id.token.claim": "false" } }
JSON
  ;; esac
  case "$have" in *oidc-usermodel-client-role-mapper*) ;; *) kc create "clients/$1/protocol-mappers/models" -r "$REALM" -f - <<'JSON'
{ "name": "permissions", "protocol": "openid-connect", "protocolMapper": "oidc-usermodel-client-role-mapper",
  "config": { "usermodel.clientRoleMapping.clientId": "pie-trader-api", "claim.name": "permissions", "jsonType.label": "String",
    "multivalued": "true", "access.token.claim": "true", "id.token.claim": "false", "userinfo.token.claim": "false" } }
JSON
  ;; esac
}

say "Website client"
[ -n "$(client_id pie-trader-web)" ] || kc create clients -r "$REALM" -s clientId=pie-trader-web
WEB="$(client_id pie-trader-web)"
kc update "clients/$WEB" -r "$REALM" -s publicClient=false -s standardFlowEnabled=true -s directAccessGrantsEnabled=false \
  -s "redirectUris=[\"$APP_URL/\",\"$APP_URL/api/auth/oauth/oidc/callback\"]" \
  -s "webOrigins=[\"$APP_URL\"]"
add_mappers "$WEB"

say "Gen AI service client (read only)"
[ -n "$(client_id pie-genai-service)" ] || kc create clients -r "$REALM" -s clientId=pie-genai-service
GENAI="$(client_id pie-genai-service)"
kc update "clients/$GENAI" -r "$REALM" -s publicClient=false -s serviceAccountsEnabled=true \
  -s standardFlowEnabled=false -s directAccessGrantsEnabled=false
add_mappers "$GENAI"
kc add-roles -r "$REALM" --uusername service-account-pie-genai-service --cclientid pie-trader-api --rolename trader.read

say "Registration client"
[ -n "$(client_id pie-registrar)" ] || kc create clients -r "$REALM" -s clientId=pie-registrar
REGISTRAR="$(client_id pie-registrar)"
kc update "clients/$REGISTRAR" -r "$REALM" -s publicClient=false -s serviceAccountsEnabled=true \
  -s standardFlowEnabled=false -s directAccessGrantsEnabled=false
kc add-roles -r "$REALM" --uusername service-account-pie-registrar --cclientid realm-management \
  --rolename manage-users --rolename view-users --rolename view-clients
# The website asks the gateway with it whether an email address may register.
add_mappers "$REGISTRAR"
kc add-roles -r "$REALM" --uusername service-account-pie-registrar --cclientid pie-trader-api --rolename access.check

if [ -n "$POSTMAN" ]; then
  say "Postman client (this computer only)"
  [ -n "$(client_id pie-trader-postman)" ] || kc create clients -r "$REALM" -s clientId=pie-trader-postman
  PM="$(client_id pie-trader-postman)"
  kc update "clients/$PM" -r "$REALM" -s publicClient=false -s serviceAccountsEnabled=true \
    -s standardFlowEnabled=false -s directAccessGrantsEnabled=false -s 'attributes."access.token.lifespan"=28800'
  add_mappers "$PM"
  kc add-roles -r "$REALM" --uusername service-account-pie-trader-postman --cclientid pie-trader-api --rolename trader.read \
    --rolename trader.execute --rolename trader.ops --rolename trader.admin --rolename trader.manual --rolename trader.squareoff
fi

if [ -n "$OWNER" ]; then
  say "Owner roles for $OWNER"
  kc add-roles -r "$REALM" --uusername "$OWNER" --cclientid pie-trader-api \
    --rolename trader.read --rolename trader.ops --rolename trader.admin --rolename trader.manual --rolename trader.squareoff ||
    fail "No user '$OWNER' in the $REALM realm. Register first, then run this again with the same name."
  OWNER_ID="$(kc get users -r "$REALM" -q "exact=true" -q "username=$OWNER" --fields id --format csv --noquotes)"
  if [ -n "$OWNER_ID" ] && ! kc get "users/$OWNER_ID/credentials" -r "$REALM" --fields type | grep -q otp; then
    kc update "users/$OWNER_ID" -r "$REALM" -s 'requiredActions=["CONFIGURE_TOTP"]'
    echo "At the next sign-in, Keycloak asks $OWNER to set up an authenticator app."
  fi
fi

say "Writing the settings"
secret() { kc get "clients/$1/client-secret" -r "$REALM" --fields value --format csv --noquotes; }
WEB_SECRET="$(secret "$WEB")"
REGISTRAR_SECRET="$(secret "$REGISTRAR")"
GENAI_SECRET="$(secret "$GENAI")"
[ -n "$WEB_SECRET" ] && [ -n "$REGISTRAR_SECRET" ] && [ -n "$GENAI_SECRET" ] || fail "Keycloak returned an empty client secret."
OIDC="$AUTH_URL/realms/$REALM/protocol/openid-connect"
OIDC_INSIDE="$OIDC"
[ -z "$SERVER" ] || OIDC_INSIDE="http://keycloak:8080/realms/$REALM/protocol/openid-connect" # never leaves the server
[ -n "$SERVER" ] || OIDC_INSIDE="$LOCAL_AUTH/realms/$REALM/protocol/openid-connect"
if [ -n "$PUBLIC_URL" ]; then
  set_env "$UI_ENV" APP_URL "$PUBLIC_URL"
  set_env "$UI_ENV" PIE_BEHIND_PROXY true
  set_env "$UI_ENV" PIE_SIGN_IN_PAGES_FROM "$LOCAL_AUTH"
  set_env "$GATEWAY_ENV" JWT_ISSUER_URI "$PUBLIC_URL/realms/$REALM" ''
  set_env "$GATEWAY_ENV" SPRING_SECURITY_OAUTH2_RESOURCESERVER_JWT_JWK_SET_URI "$OIDC_INSIDE/certs" ''
  set_env "$GATEWAY_ENV" PIE_TRADER_FRONTEND_ORIGIN "$PUBLIC_URL" ''
elif [ -z "$SERVER" ] && grep -q '^PIE_SIGN_IN_PAGES_FROM=' "$UI_ENV"; then # sharing was switched off
  set_env "$UI_ENV" APP_URL "$APP_URL"
  unset_env "$UI_ENV" PIE_BEHIND_PROXY
  unset_env "$UI_ENV" PIE_SIGN_IN_PAGES_FROM
  set_env "$GATEWAY_ENV" JWT_ISSUER_URI "$LOCAL_AUTH/realms/$REALM" ''
  unset_env "$GATEWAY_ENV" SPRING_SECURITY_OAUTH2_RESOURCESERVER_JWT_JWK_SET_URI
  set_env "$GATEWAY_ENV" PIE_TRADER_FRONTEND_ORIGIN "$APP_URL" ''
fi
set_env "$UI_ENV" CUSTOM_OIDC_NAME "PIE Trader"
set_env "$UI_ENV" CUSTOM_OIDC_CLIENT_ID pie-trader-web
set_env "$UI_ENV" CUSTOM_OIDC_CLIENT_SECRET "$WEB_SECRET"
set_env "$UI_ENV" CUSTOM_OIDC_AUTH_URL "$OIDC/auth"
set_env "$UI_ENV" CUSTOM_OIDC_TOKEN_URL "$OIDC_INSIDE/token"
set_env "$UI_ENV" CUSTOM_OIDC_USERINFO_URL "$OIDC_INSIDE/userinfo"
set_env "$UI_ENV" PIE_REGISTRAR_CLIENT_ID pie-registrar
set_env "$UI_ENV" PIE_REGISTRAR_CLIENT_SECRET "$REGISTRAR_SECRET"
# The gateway switches people's sign-in on and off with the same client.
KEYCLOAK_INSIDE="$LOCAL_AUTH"
[ -z "$SERVER" ] || KEYCLOAK_INSIDE=http://keycloak:8080
set_env "$GATEWAY_ENV" PIE_KEYCLOAK_URL "$KEYCLOAK_INSIDE" ''
set_env "$GATEWAY_ENV" PIE_REGISTRAR_CLIENT_ID pie-registrar ''
set_env "$GATEWAY_ENV" PIE_REGISTRAR_CLIENT_SECRET "$REGISTRAR_SECRET" ''
if ! tr -d '\r' <"$UI_ENV" | grep -Eq '^PIE_VAULT_KEY=.?[0-9a-fA-F]{64}.?$'; then
  set_env "$UI_ENV" PIE_VAULT_KEY "$(openssl rand -hex 32)"
fi
# One shared key for the Risk Engine, the gateway and the UI.
RISK_KEY="$(tr -d '\r' <"$UI_ENV" | sed -nE 's/^PIE_RISK_KEY=.?([0-9a-f]{64}).?$/\1/p')"
[ -n "$RISK_KEY" ] || RISK_KEY="$(openssl rand -hex 32)"
set_env "$UI_ENV" PIE_RISK_KEY "$RISK_KEY"
set_env "$GATEWAY_ENV" PIE_RISK_KEY "$RISK_KEY" ''
set_env "$INFRA_ENV" PIE_RISK_KEY "$RISK_KEY" ''
# One shared key for the Python engine and those who may ask it.
ANALYTICS_KEY="$(tr -d '\r' <"$UI_ENV" | sed -nE 's/^PIE_ANALYTICS_KEY=.?([0-9a-f]{64}).?$/\1/p')"
[ -n "$ANALYTICS_KEY" ] || ANALYTICS_KEY="$(openssl rand -hex 32)"
set_env "$UI_ENV" PIE_ANALYTICS_KEY "$ANALYTICS_KEY"
set_env "$GATEWAY_ENV" PIE_ANALYTICS_KEY "$ANALYTICS_KEY" ''
set_env "$INFRA_ENV" PIE_ANALYTICS_KEY "$ANALYTICS_KEY" ''
if [ -n "${OWNER_ID:-}" ]; then
  OWNER_EMAIL="$(kc get "users/$OWNER_ID" -r "$REALM" --fields email --format csv --noquotes)"
  set_env "$GATEWAY_ENV" PIE_TRADING_CLIENT "$OWNER_EMAIL" ''
fi
if [ -n "$POSTMAN" ]; then
  CLIENT="$(tr -d '\r' <"$GATEWAY_ENV" | sed -n 's/^PIE_TRADING_CLIENT=//p')"
  if [ -z "$CLIENT" ]; then
    CLIENT=postman@test.local
    set_env "$GATEWAY_ENV" PIE_TRADING_CLIENT "$CLIENT" ''
  fi
  set_env "$GATEWAY_ENV" PIE_DOCS_PUBLIC true '' # opens Swagger in the browser
  PM_SECRET="$(secret "$PM")"
  TOKEN="$(curl -fsS "$OIDC_INSIDE/token" -d grant_type=client_credentials -d client_id=pie-trader-postman \
    --data-urlencode "client_secret=$PM_SECRET" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')"
  [ -n "$TOKEN" ] || fail "Keycloak gave no token for Postman."
  mkdir -p "$ROOT/postman"
  PM_ENV="$ROOT/postman/pie-trader-local.postman_environment.json"
  {
    printf '{ "name": "PIE Trader local", "values": ['
    sep=
    for pair in "gateway_base_url=http://localhost:8080" "ui_base_url=http://localhost:3000" "genai_base_url=http://localhost:8010" \
      "keycloak_auth_url=$OIDC/auth" "keycloak_token_url=$OIDC_INSIDE/token" "keycloak_client_id=pie-trader-postman" \
      "keycloak_client_secret=$PM_SECRET" "access_token=$TOKEN"; do
      printf '%s\n  { "key": "%s", "value": "%s", "enabled": true }' "$sep" "${pair%%=*}" "${pair#*=}"
      sep=,
    done
    printf '\n] }\n'
  } >"$PM_ENV"
  echo "Import into Postman: postman/pie-trader-local.postman_environment.json. It holds secrets; Git ignores it."
fi
if [ -z "$SERVER" ] && [ -d "$(dirname "$GENAI_ENV")" ]; then
  [ -f "$GENAI_ENV" ] || cp "$(dirname "$GENAI_ENV")/.env.example" "$GENAI_ENV"
  set_env "$GENAI_ENV" PIE_TRADER_TOKEN_URL "$OIDC_INSIDE/token"
  set_env "$GENAI_ENV" PIE_TRADER_CLIENT_ID pie-genai-service
  set_env "$GENAI_ENV" PIE_TRADER_CLIENT_SECRET "$GENAI_SECRET"
fi

if [ -n "$SERVER" ]; then
  if ! grep -q '^ANGELONE_PUBLIC_IP=' "$GATEWAY_ENV"; then
    ADDRESS="$(curl -4fsS --max-time 10 https://api.ipify.org || true)"
    set_env "$GATEWAY_ENV" ANGELONE_PUBLIC_IP "${ADDRESS:-127.0.0.1}" ''
    set_env "$GATEWAY_ENV" ANGELONE_LOCAL_IP "${ADDRESS:-127.0.0.1}" ''
    echo "This server's address for SmartAPI: ${ADDRESS:-not found; set ANGELONE_PUBLIC_IP in deploy/server/gateway.env}"
  fi
  say "Building and starting everything. The first time takes about ten minutes."
  compose up -d --build
  printf '\nDONE. Open %s\nKeep a copy of deploy/server/.env, ui.env and gateway.env somewhere safe: without PIE_VAULT_KEY the saved broker details cannot be opened.\n' "$APP_URL"
  exit 0
fi
compose up -d pgadmin
[ -z "$PUBLIC_URL" ] || { printf '\nDONE. Login is set up for %s\n%s\n' "$PUBLIC_URL" "$INBOX"; exit 0; }
printf '\nDONE. Restart the UI (npm run dev), then open http://localhost:3000\n%s\npgAdmin, to look into the database: http://localhost:5050\n' "$INBOX"
