#!/bin/sh
# Restores a backup into the ERP database, replacing everything in it.
# Accepts: a Render export (*.dir.tar.gz, pg_dump directory format) or a nightly backup (*.dump).
# Run inside the "db" container:  ktech-restore /backups/<file>
# Stop the "app" container first, start it again when this finishes.
set -eu

FILE="${1:-}"
DB="${POSTGRES_DB:-ktech}"
USER="${POSTGRES_USER:-ktech}"
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
  echo "ใช้แบบนี้: ktech-restore /backups/<ชื่อไฟล์ backup>"
  echo "ไฟล์ที่มีใน /backups:"; ls -1 /backups 2>/dev/null || true
  exit 1
fi

WORK=""
cleanup() { [ -n "$WORK" ] && rm -rf "$WORK"; }
trap cleanup EXIT

case "$FILE" in
  *.tar.gz|*.tgz)
    WORK="$(mktemp -d /tmp/restore.XXXXXX)"
    echo "แตกไฟล์ $FILE ..."
    tar xzf "$FILE" -C "$WORK"
    TOC="$(find "$WORK" -name toc.dat | head -n 1)"
    [ -n "$TOC" ] || { echo "ไม่พบ toc.dat ในไฟล์นี้ (ไม่ใช่ backup ของ Render?)"; exit 1; }
    SOURCE="$(dirname "$TOC")"
    ;;
  *) SOURCE="$FILE" ;;
esac

echo "ตัดการเชื่อมต่ออื่นกับฐานข้อมูล $DB ..."
psql -v ON_ERROR_STOP=1 -U "$USER" -d postgres -q -c \
  "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$DB' and pid <> pg_backend_pid();" >/dev/null

echo "ล้างข้อมูลเดิม ..."
psql -v ON_ERROR_STOP=1 -U "$USER" -d "$DB" -q \
  -c "drop schema if exists drizzle cascade;" \
  -c "drop schema if exists public cascade;" \
  -c "create schema public;"

echo "กู้ข้อมูลจาก backup (อาจใช้เวลาหลายนาที) ..."
pg_restore -U "$USER" -d "$DB" --no-owner --no-privileges --jobs=2 "$SOURCE"

echo "ตรวจผล:"
psql -U "$USER" -d "$DB" -c "select count(*) as users from users;"
echo "เสร็จแล้ว เปิด container app ได้เลย"
