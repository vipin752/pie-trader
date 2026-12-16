#!/usr/bin/env bash
# Shows what is stored in the local PostgreSQL. It only reads.
#
#   bash scripts/show-db.sh                        every table and its row count
#   bash scripts/show-db.sh risk.client_approval   the columns and 20 rows of one table
set -euo pipefail
db() { docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' pietrader-postgres psql -U pietrader -d pietrader -v ON_ERROR_STOP=1 -P pager=off "$@"; }

if [ -z "${1:-}" ]; then
  db <<'SQL'
SELECT table_schema AS "schema", table_name AS "table",
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint AS "rows"
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1, 2;
SQL
else
  case "$1" in *[!a-z0-9_.]*) echo "Use a name from the list, such as risk.client_approval" >&2; exit 1 ;; esac
  db -c "\\d $1" -c "SELECT * FROM $1 LIMIT 20"
fi
