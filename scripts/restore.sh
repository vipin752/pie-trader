#!/usr/bin/env bash
# Tests a backup, or brings one back.
#
#   bash scripts/restore.sh                      tests the newest backup. Your data is not touched
#   bash scripts/restore.sh 2026-12-21_091500    tests that one
#   bash scripts/restore.sh 2026-12-21_091500 --replace    puts it in the place of today's data
#
# Before --replace: stop start.sh (Ctrl+C) and the gateway in IntelliJ. What was there before is saved first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${PIE_BACKUPS:-$ROOT/backups}"
BOX="${PIE_POSTGRES_BOX:-pietrader-postgres}"
fail() { printf 'STOPPED: %s\n' "$1" >&2; exit 1; }
NAME="${1:-$(ls -1 "$DIR" 2>/dev/null | grep -E '^20[0-9-]+_[0-9]{6}$' | sort | tail -1)}"
[ -n "$NAME" ] || fail "There is no backup yet. Make one: bash scripts/backup.sh"
case "$NAME" in *[!0-9_-]*) fail "Use a name from the folder backups, such as 2026-12-21_091500" ;; esac
FROM="$DIR/$NAME"
[ -d "$FROM" ] || fail "There is no backup $NAME in $DIR"
USER_NAME="$(docker exec "$BOX" printenv POSTGRES_USER | tr -d '\r')"
sql() { docker exec -i "$BOX" env PGOPTIONS="-c client_min_messages=warning" psql -U "$USER_NAME" -d "$1" -v ON_ERROR_STOP=1 -Atqc "$2" | tr -d '\r'; }
ROWS="SELECT coalesce(sum((xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint), 0) || ' rows in ' || count(*) || ' tables' FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')"
into() { docker exec -i "$BOX" pg_restore -U "$USER_NAME" --exit-on-error -d "$2" "${@:3}" <"$1"; }

if [ "${2:-}" = "--replace" ]; then
  # The gateway, Python and the Risk Engine would write into it meanwhile.
  docker stop pietrader-risk-engine pie-trader-keycloak >/dev/null 2>&1 || true
  for file in "$FROM"/*.dump; do
    db="$(basename "$file" .dump)"
    [ "$db" = postgres ] && continue
    busy="$(sql postgres "SELECT count(*) FROM pg_stat_activity WHERE datname = '$db'")"
    [ "$busy" = 0 ] || fail "$db is in use by $busy programs. Stop start.sh, the gateway in IntelliJ and pgAdmin, then run this again. Nothing was changed."
  done
  bash "$ROOT/scripts/backup.sh"
  for file in "$FROM"/*.dump; do
    db="$(basename "$file" .dump)"
    [ "$db" = postgres ] && continue
    owner="$(sql postgres "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '$db'")" # the login has its own user
    [ -n "$owner" ] || fail "$db does not exist on this computer yet. Run bash scripts/start.sh once, stop it, then run this again."
    sql postgres "DROP DATABASE \"$db\""
    sql postgres "CREATE DATABASE \"$db\" OWNER \"$owner\""
    into "$file" "$db"
    echo "$db: $(sql "$db" "$ROWS")"
  done
  # Redis holds the open positions of now; they do not belong to the older data.
  echo "Brought back $NAME. Start again with: bash scripts/start.sh. If a paper trade was open, look at Performance, Paper test."
  exit 0
fi
[ -z "${2:-}" ] || fail "The second word can only be --replace"

trap 'sql postgres "DROP DATABASE IF EXISTS restore_check" >/dev/null 2>&1 || true' EXIT
for file in "$FROM"/*.dump; do
  db="$(basename "$file" .dump)"
  sql postgres "DROP DATABASE IF EXISTS restore_check"
  sql postgres "CREATE DATABASE restore_check"
  into "$file" restore_check --no-owner
  echo "$db: $(sql restore_check "$ROWS")"
done
echo "Backup $NAME can be brought back. Your data was not touched."
