#!/usr/bin/env bash
# Sets up KTech ERP on a new Ubuntu VPS. Run once as root: bash /opt/ktech/install.sh
# Safe to run again: secrets already entered are kept.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

[ "$(id -u)" = 0 ] || { echo "ต้องรันด้วย root"; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] || [ "${ID:-}" = debian ] || { echo "ใช้ได้กับ Ubuntu หรือ Debian เท่านั้น (เครื่องนี้คือ ${PRETTY_NAME:-ไม่ทราบ})"; exit 1; }
# Windows may have saved the files with CRLF line ends
sed -i 's/\r$//' ./*.sh Caddyfile docker-compose.yml
chmod 700 . ; chmod +x ktech.sh install.sh
mkdir -p data/postgres data/caddy backups

echo "[1/5] ติดตั้งโปรแกรมที่ต้องใช้"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q curl ca-certificates cron ufw openssl unattended-upgrades
docker compose version >/dev/null 2>&1 || curl -fsSL https://get.docker.com | sh
systemctl enable --now docker cron

echo "[2/5] เปิดไฟร์วอลล์ (เหลือเฉพาะ SSH และเว็บ)"
for port in $(sshd -T 2>/dev/null | awk '$1 == "port" {print $2}' | sort -u) ${SSH_CONNECTION:+$(echo "$SSH_CONNECTION" | awk '{print $4}')} 22; do
  ufw allow "$port/tcp" >/dev/null
done
ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null

echo "[3/5] ตั้งค่าระบบ"
umask 077
touch .env app.env
has() { grep -q "^$2=." "$1"; }
has .env DB_PASSWORD || echo "DB_PASSWORD=$(openssl rand -hex 24)" >> .env
if ! has .env SITE_ADDRESS; then
  ip="$(curl -4fsS --max-time 15 https://api.ipify.org || hostname -I | awk '{print $1}')"
  # Until there is a domain: sslip.io names point at the IP inside them, and work with HTTPS
  echo "SITE_ADDRESS=${ip//./-}.sslip.io" >> .env
fi
ask() { # name, label, required
  has app.env "$1" && return 0
  local value=""
  while :; do
    read -rsp "  $2: " value; echo
    value="$(printf '%s' "$value" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
    [ -n "$value" ] || [ "$3" != yes ] && break
    echo "  ค่านี้ต้องใส่"
  done
  [ -z "$value" ] || printf '%s=%s\n' "$1" "$value" >> app.env
}
echo "  คัดลอกจาก Render › ktech-erp › Environment มาวางทีละค่า (วางแล้วไม่ขึ้นบนจอ กด Enter ได้เลย)"
ask AUTH_SECRET "AUTH_SECRET (ต้องเป็นค่าเดิม)" yes
ask VAULT_SECRET "VAULT_SECRET (บน Render ไม่มี ให้กด Enter ข้าม)" no
ask ANTHROPIC_API_KEY "ANTHROPIC_API_KEY (ไม่มีให้ข้าม)" no
ask BLOB_READ_WRITE_TOKEN "BLOB_READ_WRITE_TOKEN (ไม่มีให้ข้าม)" no
has app.env CRON_SECRET || echo "CRON_SECRET=$(openssl rand -hex 32)" >> app.env
# Used only when the database is empty; a restored backup keeps its own users
has app.env SEED_ADMIN_EMAIL || echo "SEED_ADMIN_EMAIL=admin@ktec.local" >> app.env
has app.env SEED_ADMIN_PASSWORD || echo "SEED_ADMIN_PASSWORD=$(openssl rand -hex 12)" >> app.env

echo "[4/5] ดึงโปรแกรม ERP"
if ! docker compose pull -q; then
  echo "  ดึงไม่ได้ ถ้า GitHub ตั้งเป็นส่วนตัว ให้ใส่ token ที่มีสิทธิ์ read:packages"
  read -rp "  ชื่อผู้ใช้ GitHub: " user
  docker login ghcr.io -u "$user"
  docker compose pull -q
fi

echo "[5/5] เปิดระบบ"
docker compose up -d
ln -sf "$PWD/ktech.sh" /usr/local/bin/ktech
cat > /etc/cron.d/ktech <<'C'
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/5 * * * * root ktech auto-update >> /var/log/ktech-update.log 2>&1
C
chmod 644 /etc/cron.d/ktech
echo
echo "ติดตั้งเสร็จแล้ว ขั้นต่อไป: ktech restore <ชื่อไฟล์ backup>"
echo "เว็บ: https://$(sed -n 's/^SITE_ADDRESS=//p' .env)"
