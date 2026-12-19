#!/usr/bin/env bash
# Starts all of PIE Trader on this computer, in one window:
#
#   bash scripts/start.sh
#
# To share it with others, run "bash scripts/share.sh on" in a second window
# first, then this.
#
# Docker:        PostgreSQL, Redis, Kafka, Keycloak, Risk Engine
# This window:   Java gateway, Python engine, website
#
# A part that already runs, such as the gateway in IntelliJ, is left alone.
# Ctrl+C stops what this window started. Each part writes to logs/<name>.log.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="$ROOT/logs"
mkdir -p "$LOGS"
PIDS=()

say() { printf '\n== %s\n' "$1"; }
fail() { printf '\nSTOPPED: %s\n' "$1" >&2; exit 1; }
up() { curl -s -o /dev/null --max-time 3 "$1"; } # answers at all, with any status
healthy() { curl -fs -o /dev/null --max-time 3 "$1"; }
value() { sed -n "s/^$2=//p" "$1" | tr -d '\r"\\'"'" | tail -1; }
stop() {
  trap - EXIT INT TERM
  [ ${#PIDS[@]} -eq 0 ] || { printf '\nStopping...\n'; kill "${PIDS[@]}" 2>/dev/null || true; }
}
trap stop EXIT
trap 'exit 130' INT TERM

# wait_for NAME URL SECONDS [PID]
wait_for() {
  local until=$((SECONDS + $3))
  while ! healthy "$2"; do
    if [ -n "${4:-}" ] && ! kill -0 "$4" 2>/dev/null; then
      tail -n 25 "$LOGS/$1.log" >&2
      fail "$1 stopped while starting. The reason is above and in logs/$1.log"
    fi
    if [ $SECONDS -ge $until ]; then
      [ -z "${4:-}" ] || tail -n 25 "$LOGS/$1.log" >&2
      fail "$1 did not answer at $2"
    fi
    sleep 2
  done
  echo "   $1 is ready"
}

java21() {
  local home
  for home in "${JAVA_HOME:-}" "$HOME"/.jdks/*21* "/c/Program Files/Java/"*21* "/c/Program Files/Eclipse Adoptium/"*21* \
    "/c/Program Files/Microsoft/"*21* /usr/lib/jvm/*21*; do
    [ -x "$home/bin/java" ] || [ -x "$home/bin/java.exe" ] || continue
    "$home/bin/java" -version 2>&1 | grep -q 'version "21' && { echo "$home"; return; }
  done
  return 1
}

# changed NAME FILE...: true if the files differ from the last successful install
changed() { [ "$(cat "${@:2}" | cksum)" != "$(cat "$LOGS/$1.stamp" 2>/dev/null)" ]; }
remember() { cat "${@:2}" | cksum >"$LOGS/$1.stamp"; }

docker info >/dev/null 2>&1 || fail "Docker is not running. Open Docker Desktop and try again."
command -v node >/dev/null || fail "Node.js is missing. Install it from https://nodejs.org"
[ -f "$ROOT/infrastructure/.env" ] || fail "infrastructure/.env is missing. See step 1 in docs/LOCAL_SETUP.md"

say "Databases"
(cd "$ROOT/infrastructure" && docker compose up -d postgres redis zookeeper kafka) >"$LOGS/docker.log" 2>&1 || { tail -n 15 "$LOGS/docker.log" >&2; fail "Docker could not start the databases."; }
# Kafka carries the prices from Java to Python. Without it there is no side and no setup.
for try in $(seq 40); do
  docker exec pietrader-kafka kafka-broker-api-versions --bootstrap-server localhost:9092 >/dev/null 2>&1 && break
  [ "$try" -lt 40 ] || { docker logs --tail 15 pietrader-kafka >&2 || true; fail "Kafka does not answer. Try: docker restart pietrader-zookeeper pietrader-kafka"; }
  sleep 3
done
echo "   PostgreSQL, Redis and Kafka are ready"
if ! ls -d "$ROOT/backups/$(date +%Y-%m-%d)"_?????? >/dev/null 2>&1; then
  # Before the update below changes anything. Without a backup the start goes on, but you are told.
  bash "$ROOT/scripts/backup.sh" >"$LOGS/backup.log" 2>&1 && echo "   $(tail -n 1 "$LOGS/backup.log")" || echo "   WARNING: today's backup failed. See logs/backup.log"
fi

say "Login (Keycloak)"
bash "$ROOT/scripts/setup-keycloak.sh" >"$LOGS/login.log" 2>&1 || { tail -n 15 "$LOGS/login.log" >&2; fail "The login could not be set up."; }
PUBLIC="$(value "$ROOT/infrastructure/.env" PIE_PUBLIC_URL)"
echo "   Keycloak is ready"

say "Risk Engine (Java 25, in Docker)"
(cd "$ROOT/infrastructure" && docker compose up -d --build risk-engine) >"$LOGS/risk-engine.log" 2>&1 || { tail -n 25 "$LOGS/risk-engine.log" >&2; fail "The Risk Engine could not be built."; }
wait_for risk-engine http://localhost:8081/actuator/health 180

say "Java gateway"
GATEWAY="$ROOT/backend/pietrader-gateway"
if up http://localhost:8080/health; then
  echo "   Already running (IntelliJ?), so it is left alone. Restart it there if the code or .env changed."
else
  JAVA="$(java21)" || fail "Java 21 is missing. Install it, or start the gateway in IntelliJ first and run this again."
  echo "   Building..."
  (cd "$GATEWAY" && JAVA_HOME="$JAVA" bash ./mvnw -q -DskipTests package) >"$LOGS/gateway.log" 2>&1 || { tail -n 25 "$LOGS/gateway.log" >&2; fail "The gateway did not build."; }
  (
    cd "$GATEWAY"
    while IFS= read -r line; do
      line="${line%$'\r'}"
      case "$line" in [A-Z]*=*) export "${line%%=*}=${line#*=}" ;; esac
    done <.env
    exec "$JAVA/bin/java" -jar target/pietrader-gateway-0.0.1-SNAPSHOT.jar
  ) >"$LOGS/gateway.log" 2>&1 < /dev/null &
  PIDS+=($!)
fi
GATEWAY_PID="${PIDS[0]:-}"

say "Python engine"
PYTHON_PID=
if healthy http://localhost:8000/health; then
  echo "   Already running, so it is left alone"
else
  cd "$ROOT/analytics"
  PY=.venv/Scripts/python
  [ -x "$PY" ] || [ -x "$PY.exe" ] || PY=.venv/bin/python
  if [ ! -x "$PY" ] && [ ! -x "$PY.exe" ]; then
    echo "   First time: preparing Python..."
    for try in "py -3.12" "py -3" python3.12 python3 python; do
      $try -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null && { $try -m venv .venv; break; }
    done
    PY=.venv/Scripts/python
    [ -x "$PY" ] || [ -x "$PY.exe" ] || PY=.venv/bin/python
    [ -x "$PY" ] || [ -x "$PY.exe" ] || fail "Python 3.11 or newer is missing. Install 3.12 from https://python.org"
    rm -f "$LOGS/python.stamp"
  fi
  if changed python requirements.txt ../pyproject.toml; then
    echo "   Installing packages..."
    { "$PY" -m pip install -r requirements.txt && (cd "$ROOT" && "analytics/$PY" -m pip install -e ".[live]"); } >"$LOGS/python.log" 2>&1 ||
      { tail -n 15 "$LOGS/python.log" >&2; fail "The Python packages could not be installed."; }
    remember python requirements.txt ../pyproject.toml
  fi
  PASSWORD="$(value "$ROOT/infrastructure/.env" POSTGRES_PASSWORD | node -p 'encodeURIComponent(require("fs").readFileSync(0, "utf8").trim())')"
  PIE_ANALYTICS_KEY="$(value "$ROOT/infrastructure/.env" PIE_ANALYTICS_KEY)" POSTGRES_URL="postgresql://pietrader:$PASSWORD@localhost:5432/pietrader" \
    "$PY" -m uvicorn app:app --host 127.0.0.1 --port 8000 >"$LOGS/python.log" 2>&1 </dev/null &
  PYTHON_PID=$!
  PIDS+=("$PYTHON_PID")
fi

say "Website"
WEBSITE_PID=
if [ -n "$PUBLIC" ]; then
  # While shared, scripts/share.sh runs the website in its own window.
  echo "   Shared at $PUBLIC, so the website runs in the share.sh window"
else
  up http://localhost:3000/api/health && fail "Something already runs on port 3000. Close the old website window (Ctrl+C) and run this again."
  cd "$ROOT/ui"
  if [ ! -d node_modules ] || changed website package.json package-lock.json; then
    echo "   Installing packages..."
    npm install --no-save >"$LOGS/website.log" 2>&1 || { tail -n 15 "$LOGS/website.log" >&2; fail "The website packages could not be installed."; }
    remember website package.json package-lock.json
  fi
  node --import tsx server.ts >"$LOGS/website.log" 2>&1 </dev/null &
  WEBSITE_PID=$!
  PIDS+=("$WEBSITE_PID")
fi

say "Waiting for all parts (the gateway takes about a minute)"
[ -z "$GATEWAY_PID" ] || wait_for gateway http://localhost:8080/health 240 "$GATEWAY_PID"
[ -z "$PYTHON_PID" ] || wait_for python http://localhost:8000/health 120 "$PYTHON_PID"
[ -z "$WEBSITE_PID" ] || wait_for website http://localhost:3000/api/health 120 "$WEBSITE_PID"

[ -n "$(value "$ROOT/infrastructure/.env" SMTP_HOST)" ] && MAIL="real inboxes" || MAIL="http://localhost:8025"
cat <<TEXT

PIE TRADER IS RUNNING

  Open it      ${PUBLIC:-http://localhost:3000}
  Email codes  $MAIL
  Database     http://localhost:5050

Keep this window open. Ctrl+C stops it.
TEXT
# Until Ctrl+C, or until one of the parts stops by itself.
while true; do
  for pid in "${PIDS[@]}"; do
    kill -0 "$pid" 2>/dev/null || { tail -n 20 "$LOGS"/{gateway,python,website}.log >&2 || true; fail "One of the parts has stopped. See above."; }
  done
  sleep 5
done
