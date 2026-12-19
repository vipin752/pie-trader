#!/usr/bin/env bash
# Saves every database of PIE Trader (trades, limits, people, record, login) to the folder backups.
#
#   bash scripts/backup.sh
#
# start.sh does this once a day by itself. The newest 14 days are kept. The files hold private data and logins, so git
# ignores the folder: copy it to a USB disk or your own drive, because a broken computer takes this folder with it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${PIE_BACKUPS:-$ROOT/backups}"
BOX="${PIE_POSTGRES_BOX:-pietrader-postgres}"
KEEP=14
TO="$DIR/$(date +%Y-%m-%d_%H%M%S)"
PART="$TO.part"
mkdir -p "$PART"
chmod 700 "$DIR" "$PART" 2>/dev/null || true
trap 'rm -rf "$PART"' EXIT

USER_NAME="$(docker exec "$BOX" printenv POSTGRES_USER | tr -d '\r')"
for name in $(docker exec "$BOX" psql -U "$USER_NAME" -d postgres -Atc "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname NOT LIKE 'restore_check%' ORDER BY 1" | tr -d '\r'); do
  docker exec "$BOX" pg_dump -U "$USER_NAME" -Fc "$name" >"$PART/$name.dump"
  docker exec -i "$BOX" pg_restore --list <"$PART/$name.dump" >/dev/null # a cut file is no backup
done
mv "$PART" "$TO" # only a complete backup gets its name
ls -1d "$DIR"/20*-*_?????? 2>/dev/null | sort -r | tail -n +$((KEEP + 1)) | while IFS= read -r old; do rm -rf "$old"; done
echo "Saved to $TO ($(du -sh "$TO" | cut -f1))"
