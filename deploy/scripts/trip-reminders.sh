#!/usr/bin/env bash
# Sends due trip reminders for confirmed MTG transfers (team Telegram group
# the day before, 2 hours and 1 hour before; guest email the day before).
# The work happens in the website (src/lib/reminders/trip-reminders.ts);
# this script only knocks on its door. Run as the mtg user:
#   bash deploy/scripts/trip-reminders.sh                 # send what is due now
#   bash deploy/scripts/trip-reminders.sh --dry           # show what is due, send nothing
#   bash deploy/scripts/trip-reminders.sh --chats         # list Telegram groups the bot has seen
#   bash deploy/scripts/trip-reminders.sh --install-cron  # run it every 5 minutes
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
APP_ENV="$REPO_DIR/deploy/.env"
LOG_DIR="$HOME/logs"
get() { grep -E "^$1=" "$APP_ENV" | head -n1 | cut -d= -f2- | tr -d "\"'"; }

if [ "${1:-}" = "--install-cron" ]; then
  mkdir -p "$LOG_DIR"
  line="*/5 * * * * bash $REPO_DIR/deploy/scripts/trip-reminders.sh >> $LOG_DIR/trip-reminders.log 2>&1"
  ( crontab -l 2>/dev/null | grep -v 'deploy/scripts/trip-reminders.sh' || true ; echo "$line" ) | crontab -
  echo "Installed: trip reminders every 5 minutes. Log: ~/logs/trip-reminders.log"
  exit 0
fi

SECRET=$(get CRON_SECRET)
[ -n "$SECRET" ] || { echo "CRON_SECRET is empty in deploy/.env" >&2; exit 1; }

query=""
case "${1:-}" in
  --dry) query="?dry=1" ;;
  --chats) query="?chats=1" ;;
esac

echo "[$(date -u +%FT%TZ)] $(curl -s --max-time 120 -X POST -H "Authorization: Bearer $SECRET" "http://127.0.0.1:3000/api/cron/trip-reminders/$query")"
