#!/usr/bin/env bash
# On the server: fetch the newest code, build it and restart what changed.
#   bash scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
git pull --ff-only
cd deploy/server
docker compose up -d --build
docker image prune -f >/dev/null
for _ in $(seq 40); do
  if docker compose exec -T frontend wget -qO- http://localhost:3000/api/health >/dev/null 2>&1; then
    docker compose ps --format 'table {{.Service}}\t{{.Status}}'
    echo "PIE Trader is running."
    exit 0
  fi
  sleep 3
done
docker compose ps
echo "The website did not start. Look at: cd deploy/server && docker compose logs --tail 50 frontend" >&2
exit 1
