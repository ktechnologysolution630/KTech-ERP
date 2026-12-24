#!/usr/bin/env bash
# "ktech" command on the VPS. install.sh links it to /usr/local/bin/ktech.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
APP_IMAGE=ghcr.io/ktechnologysolution630/ktech-erp:latest

die() { echo "$*" >&2; exit 1; }

# Writes NAME=value in a file readable by root only. The value may hold any character except a line break.
put() {
  local file="$1" name="$2" value="$3" tmp
  touch "$file"; chmod 600 "$file"
  tmp="$(mktemp "./.$(basename "$file").XXXXXX")"
  grep -v "^${name}=" "$file" > "$tmp" || true
  printf '%s=%s\n' "$name" "$value" >> "$tmp"
  mv "$tmp" "$file"
}

ask_secret() { # name, label
  local value
  read -rsp "$2: " value; echo
  value="$(printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  put app.env "$1" "$value"
}

wait_healthy() {
  local i
  for i in $(seq 1 90); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' ktech-app 2>/dev/null)" = healthy ] && return 0
    sleep 2
  done
  return 1
}

# Starts the newest app image. If it does not come up, goes back to the one that was running
# and does not try the broken one again.
update_app() {
  local running newest
  docker compose pull -q app
  running="$(docker inspect -f '{{.Image}}' ktech-app 2>/dev/null || true)"
  newest="$(docker image inspect -f '{{.Id}}' "$APP_IMAGE")"
  [ "$running" = "$newest" ] && return 0
  if [ "$(cat .bad-image 2>/dev/null || true)" = "$newest" ]; then
    [ -n "$running" ] && docker tag "$running" "$APP_IMAGE"
    return 0
  fi
  echo "$(date '+%F %T') กำลังอัปเดตระบบ"
  docker compose up -d --no-deps app
  if wait_healthy; then
    echo "$(date '+%F %T') อัปเดตเสร็จ"
    docker image prune -f >/dev/null
  elif [ -n "$running" ]; then
    echo "$newest" > .bad-image
    docker tag "$running" "$APP_IMAGE"
    docker compose up -d --no-deps app
    echo "$(date '+%F %T') เวอร์ชันใหม่เปิดไม่ขึ้น กลับไปใช้เวอร์ชันเดิมแล้ว"
    return 1
  fi
}

case "${1:-}" in
  status)
    docker compose ps --format 'table {{.Name}}\t{{.Status}}'
    echo; echo "เว็บ: https://$(sed -n 's/^SITE_ADDRESS=//p' .env)"
    echo "backup ล่าสุด: $(ls -1t backups/ktech-*.dump 2>/dev/null | head -n 1 || true)"
    df -h . | tail -n 1 | awk '{print "ดิสก์ใช้ไป " $5 " เหลือ " $4}'
    ;;
  restore)
    file="${2:-}"
    [ -n "$file" ] || die "ใช้แบบนี้: ktech restore <ชื่อไฟล์ใน /opt/ktech/backups>"
    file="$(basename "$file")"
    [ -f "backups/$file" ] || die "ไม่พบไฟล์ backups/$file"
    read -rp "ข้อมูลในเครื่องนี้จะถูกแทนที่ด้วย $file ทั้งหมด พิมพ์ yes เพื่อยืนยัน: " ok
    [ "$ok" = yes ] || die "ยกเลิกแล้ว"
    exec 9>.lock; flock 9
    docker compose stop app
    if ! docker exec ktech-db ktech-restore "/backups/$file"; then
      die "กู้ข้อมูลไม่สำเร็จ ยังไม่เปิดเว็บให้ แก้แล้วสั่ง ktech restore อีกครั้ง"
    fi
    docker compose up -d app
    wait_healthy || die "เว็บยังไม่ขึ้น ดูด้วย: ktech logs"
    echo "เสร็จแล้ว เปิดเว็บได้เลย"
    ;;
  backup) docker exec ktech-backup ktech-backup-loop now ;;
  update)
    exec 9>.lock; flock 9
    rm -f .bad-image
    docker compose pull -q
    # The app goes through update_app so a broken version is rolled back
    docker compose up -d --no-deps db web scheduler backup
    update_app
    ;;
  auto-update) # every 5 minutes from /etc/cron.d/ktech
    exec 9>.lock; flock -n 9 || exit 0
    update_app
    ;;
  domain)
    name="${2:-}"
    [[ "$name" =~ ^[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$ ]] || die "ใช้แบบนี้: ktech domain erp.ชื่อโดเมน.com"
    put .env SITE_ADDRESS "$name"
    docker compose up -d web
    echo "เปลี่ยนเป็น https://$name แล้ว (รอใบรับรอง HTTPS ราว 1 นาที)"
    ;;
  facebook) # only on the day of the move: from here on this server posts to the page
    read -rp "FACEBOOK_PAGE_ID: " page
    put app.env FACEBOOK_PAGE_ID "$(printf '%s' "$page" | tr -d '[:space:]')"
    ask_secret FACEBOOK_PAGE_ACCESS_TOKEN "FACEBOOK_PAGE_ACCESS_TOKEN (พิมพ์แล้วไม่ขึ้นบนจอ)"
    docker compose up -d app scheduler
    echo "เสร็จแล้ว เครื่องนี้จะเป็นตัวโพสต์ Facebook"
    ;;
  secret)
    [[ "${2:-}" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "ใช้แบบนี้: ktech secret ANTHROPIC_API_KEY"
    ask_secret "$2" "$2 (พิมพ์แล้วไม่ขึ้นบนจอ)"
    docker compose up -d app scheduler
    ;;
  logs) docker compose logs --tail 100 "${2:-app}" ;;
  *)
    cat <<'T'
ktech status              ดูว่าระบบทำงานปกติไหม
ktech restore <ไฟล์>       กู้ข้อมูลจากไฟล์ใน /opt/ktech/backups
ktech backup              สำรองข้อมูลทันที
ktech update              อัปเดตทุกส่วน (ตัว ERP อัปเดตเองทุก 5 นาทีอยู่แล้ว)
ktech domain <โดเมน>       เปลี่ยนโดเมนของเว็บ
ktech facebook            ใส่ค่าเพจ Facebook (ทำวันย้ายจริงเท่านั้น)
ktech secret <ชื่อค่า>      เปลี่ยนค่าลับทีละตัว เช่น ANTHROPIC_API_KEY
ktech logs                ดูบันทึกเมื่อมีปัญหา
T
    ;;
esac
