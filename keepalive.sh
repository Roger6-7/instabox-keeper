#!/usr/bin/env bash
# keepalive.sh — renews this machine's own activity lease from inside the guest.
# An API lease is a platform-side signal, so it holds the 30-minute idle pause off
# even though nothing in the guest is "in use". The external keeper still owns the
# 120-minute run cycle; this only removes the idle timer as a failure mode.
set -euo pipefail

ENV_FILE=/data/home/bluextemp-bot/.env
LOG=/data/home/bluextemp-bot/keepalive.log
MACHINE_ID=m_agrjcmzwkh2ig4ymt46kkqxsn4

KEY=$(grep -m1 '^INSTABOX_API_KEY=' "$ENV_FILE" | cut -d= -f2-)
if [ -z "${KEY:-}" ]; then
  echo "$(date -u +%FT%TZ) no INSTABOX_API_KEY in $ENV_FILE" >> "$LOG"
  exit 1
fi

CODE=$(curl -sS -o /dev/null -w '%{http_code}' -m 20 -X PUT \
  "https://api.instabox.sh/v1/machines/$MACHINE_ID/activity-leases/box" \
  -H "X-API-Key: $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"ttlSeconds":3600}' || echo 000)

echo "$(date -u +%FT%TZ) lease $CODE" >> "$LOG"
[ "$CODE" = "200" ] || exit 1
