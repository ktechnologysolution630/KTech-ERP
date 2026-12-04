#!/bin/sh
# Nightly backup: pg_dump at BACKUP_HOUR (local time, TZ) into /backups/ktech-YYYY-MM-DD_HHMM.dump,
# keeping BACKUP_KEEP_DAYS days. Each file restores with: ktech-restore /backups/<file>
set -u
DB="${POSTGRES_DB:-ktech}"
USER="${POSTGRES_USER:-ktech}"
HOST="${PGHOST:-db}"
HOUR="${BACKUP_HOUR:-2}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
mkdir -p /backups

backup_now() {
  name="/backups/ktech-$(date +%Y-%m-%d_%H%M).dump"
  if pg_dump -h "$HOST" -U "$USER" -d "$DB" -Fc -f "$name.part"; then
    mv "$name.part" "$name"
    echo "$(date '+%F %T') backup ok: $name ($(du -h "$name" | cut -f1))"
    find /backups -maxdepth 1 -name 'ktech-*.dump' -mtime +"$KEEP" -print -delete
  else
    rm -f "$name.part"
    echo "$(date '+%F %T') backup FAILED"
  fi
}

[ "${1:-}" = "now" ] && { backup_now; exit 0; }

echo "backup: every day at ${HOUR}:00, keeping ${KEEP} days, into /backups"
last=""
while true; do
  today="$(date +%F)"
  if [ "$(expr "$(date +%H)" + 0)" -eq "$HOUR" ] && [ "$last" != "$today" ]; then
    backup_now
    last="$today"
  fi
  sleep 300
done
