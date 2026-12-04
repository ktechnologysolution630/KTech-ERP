# ย้าย KTech ERP ไปรันเอง (QNAP NAS หรือ VPS)

ไฟล์ชุดนี้ใช้ได้ทั้ง 2 ทาง เลือกทางไหนก็ใช้ไฟล์เดียวกัน

| | QNAP TS-332X ในออฟฟิศ | VPS (เช่า server) |
|---|---|---|
| ค่าใช้จ่าย | ไม่มีเพิ่ม (มีแค่ค่าโดเมน) | ราว 150–400 บาท/เดือน |
| ความเร็ว | ในออฟฟิศเร็วมาก, ข้างนอกขึ้นกับเน็ตออฟฟิศ | เท่ากันทุกที่ |
| ไฟดับ/เน็ตออฟฟิศล่ม | ข้างนอกเข้าไม่ได้ | ไม่กระทบ |
| แรม | 2GB พอสำหรับทีมเล็ก | เลือกได้ (แนะนำ 2GB ขึ้นไป) |

ในชุดนี้มี
- **app** ตัว ERP (เปิดที่พอร์ต 3000)
- **db** ฐานข้อมูล PostgreSQL 18 (เวอร์ชันเดียวกับ Render กู้ backup ได้ตรง ๆ)
- **backup** สำรองฐานข้อมูลทุกวันตี 2 เก็บไว้ 14 วัน
- **tunnel** Cloudflare Tunnel ให้เข้าจากข้างนอกได้ โดยไม่ต้องเปิดพอร์ตเราเตอร์

อิมเมจสร้างอัตโนมัติบน GitHub ทุกครั้งที่อัปเดตระบบ (รองรับทั้ง ARM ของ QNAP และ x86 ของ VPS) เครื่องปลายทางไม่ต้อง build เอง

---

## ขั้นที่ 0 เตรียมของ (ทำครั้งเดียว)

1. **รหัส GitHub สำหรับดึงอิมเมจ** (เพราะ repo เป็นแบบส่วนตัว)
   GitHub › Settings › Developer settings › Personal access tokens › **Tokens (classic)** › Generate new token
   ติ๊กแค่ `read:packages` ตั้งวันหมดอายุตามต้องการ แล้วคัดลอกรหัสเก็บไว้
2. **ค่าจาก Render** เปิด Render › ktech-erp › Environment แล้วจดค่าเหล่านี้ไว้ (ต้องใช้ค่าเดิม)
   - `AUTH_SECRET`
   - `VAULT_SECRET` (ถ้ามี ห้ามเปลี่ยน ไม่งั้นคลังรหัสผ่านเปิดไม่ได้)
   - `ANTHROPIC_API_KEY` (ถ้าใช้ AI ถอดแบบ)
   - `BLOB_READ_WRITE_TOKEN` (ถ้ามี)
3. **ไฟล์ backup ล่าสุด** จาก Render › ktech-erp-db › Recovery › Export (ได้ไฟล์ `.dir.tar.gz`)
4. **โดเมน** สำหรับเข้าจากข้างนอก เช่น `erp.บริษัท.com` ต้องย้าย DNS ของโดเมนมาอยู่ที่ Cloudflare (ฟรี)
   ยังไม่มีโดเมน ดูหัวข้อ "ยังไม่มีโดเมน" ท้ายคู่มือ

---

## ขั้นที่ 1 สร้าง Cloudflare Tunnel (ให้เข้าจากข้างนอกได้)

1. เข้า https://one.dash.cloudflare.com › **Networks › Tunnels** › **Create a tunnel** › เลือก **Cloudflared**
2. ตั้งชื่อ เช่น `ktech-erp` › Save
3. หน้าถัดไปจะมีคำสั่งติดตั้ง ให้คัดลอกเฉพาะ **token** (ข้อความยาว ๆ หลัง `--token`) เก็บไว้
4. กด Next ไปหน้า **Public Hostname** แล้วใส่
   - Subdomain: `erp` / Domain: โดเมนของคุณ
   - Service Type: `HTTP` / URL: `app:3000`
5. Save tunnel

(รีโมตช่วยเหลือใช้ websocket ผ่าน tunnel นี้ได้เลย ไม่ต้องตั้งอะไรเพิ่ม)

---

## ขั้นที่ 2 แก้ไฟล์ docker-compose.yml

เปิดไฟล์ `deploy/nas/docker-compose.yml` แก้ทุกบรรทัดที่มี `# <-- เปลี่ยน`

- `change-this-db-password` เปลี่ยนเป็นรหัสฐานข้อมูลใหม่ **ใส่ให้เหมือนกันทั้ง 3 จุด** (POSTGRES_PASSWORD, ใน DATABASE_URL, PGPASSWORD)
- `AUTH_SECRET`, `VAULT_SECRET`, `ANTHROPIC_API_KEY`, `BLOB_READ_WRITE_TOKEN` ใส่ค่าเดิมจาก Render
- `TUNNEL_TOKEN` ใส่ token จากขั้นที่ 1

---

## ทาง A: ติดตั้งบน QNAP (Container Station)

### A1. เตรียม NAS
1. แนะนำอัปเดตเฟิร์มแวร์เป็น QTS 5 ก่อน: Control Panel › System › Firmware Update
2. App Center › ติดตั้ง/อัปเดต **Container Station**
3. File Station › โฟลเดอร์ `Container` › สร้างโฟลเดอร์ `ktech` แล้วข้างในสร้าง `postgres` และ `backups`
   (จะได้ `/share/Container/ktech/postgres` และ `/share/Container/ktech/backups`)
4. อัปโหลดไฟล์ backup จาก Render (`.dir.tar.gz`) ไปไว้ใน `ktech/backups`

### A2. ใส่รหัสดึงอิมเมจจาก GitHub
Container Station › **Registry** (QTS 4.5 อยู่ใน Preferences › Registry) › Add
- URL: `ghcr.io`
- Username: ชื่อผู้ใช้ GitHub
- Password: token จากขั้นที่ 0 ข้อ 1

### A3. สร้างแอป
1. Container Station › **Create** › **Create Application** (QTS 5: Applications › Create)
2. ตั้งชื่อ `ktech`
3. วางเนื้อหาไฟล์ `docker-compose.yml` ที่แก้แล้วลงในช่อง YAML › **Validate** › **Create**
4. รอดึงอิมเมจ (ครั้งแรกหลายนาที)

### A4. กู้ข้อมูลจาก Render (ทำครั้งเดียวตอนย้าย)
1. ในแอป `ktech` กด **Stop** ที่ container `ktech-app` (ให้ `ktech-db` ทำงานอยู่)
2. คลิก container `ktech-db` › **Terminal** (หรือ Execute) › คำสั่ง `sh` › OK
3. พิมพ์ (เปลี่ยนชื่อไฟล์ให้ตรง)
   ```
   ktech-restore /backups/2026-12-04T06_31Z.dir.tar.gz
   ```
   จะขึ้น `users` เท่ากับจำนวนผู้ใช้ และ "เสร็จแล้ว"
4. กลับไปกด **Start** ที่ `ktech-app`

### A5. ใช้งาน
- ในออฟฟิศ: `http://<IP ของ NAS>:3000`
- ข้างนอก: `https://erp.โดเมนของคุณ`
- ล็อกอินด้วยอีเมล/รหัสเดิมจาก Render ได้ทันที

---

## ทาง B: ติดตั้งบน VPS (Ubuntu)

```bash
# ติดตั้ง Docker
curl -fsSL https://get.docker.com | sh

# เตรียมโฟลเดอร์
sudo mkdir -p /opt/ktech/postgres /opt/ktech/backups
cd /opt/ktech
# คัดลอก docker-compose.yml ที่แก้แล้วมาไว้ที่นี่ แล้วบอกตำแหน่งข้อมูล
echo "KTECH_DIR=/opt/ktech" > .env

# ใส่รหัสดึงอิมเมจ (Password = token จากขั้นที่ 0)
docker login ghcr.io -u <ชื่อผู้ใช้ GitHub>

docker compose up -d
```

กู้ข้อมูลจาก Render: อัปโหลดไฟล์ `.dir.tar.gz` ไปไว้ที่ `/opt/ktech/backups` แล้ว
```bash
docker stop ktech-app
docker exec ktech-db ktech-restore /backups/<ชื่อไฟล์>.dir.tar.gz
docker start ktech-app
```

บน VPS ถ้าไม่ต้องการให้เปิดพอร์ต 3000 ตรง ๆ ให้ลบ 2 บรรทัด `ports:` ของ app ออก (เข้าผ่าน tunnel อย่างเดียว)

**ใช้ NAS เก็บ backup ของ VPS:** บน QNAP เปิด Hybrid Backup Sync › Sync › ดึงโฟลเดอร์ `/opt/ktech/backups` จาก VPS ผ่าน SFTP/rsync มาเก็บทุกวัน

---

## งานประจำ

**อัปเดตระบบเป็นเวอร์ชันล่าสุด** (หลังมีการแก้ระบบและ GitHub สร้างอิมเมจเสร็จ)
- QNAP: Container Station › แอป `ktech` › เลือก container `ktech-app` › **Recreate** และติ๊ก "pull image"
  ถ้าเวอร์ชันนั้นไม่มีปุ่ม Recreate: ลบแอป `ktech` แล้วสร้างใหม่ด้วย YAML เดิม (ข้อมูลไม่หาย เพราะเก็บอยู่ใน `/share/Container/ktech`)
- VPS: `cd /opt/ktech && docker compose pull && docker compose up -d`

ระบบปรับโครงสร้างฐานข้อมูลให้เองตอนเปิด ไม่ต้องทำอะไรเพิ่ม

**สำรองข้อมูล** อยู่ที่ `ktech/backups` ชื่อ `ktech-ปี-เดือน-วัน_เวลา.dump` ทุกวันตี 2
- สำรองทันที: Terminal ของ `ktech-backup` › `ktech-backup-loop now`
- กู้กลับ: เหมือนขั้น A4 แต่ใช้ไฟล์ `.dump`
- แนะนำตั้ง Hybrid Backup Sync คัดลอกโฟลเดอร์ `backups` ไปอีกที่ (USB / คลาวด์) กันเครื่องเสีย

---

## ยังไม่มีโดเมน

- **ชั่วคราว (ทดสอบ):** ใน docker-compose.yml เปลี่ยน service `tunnel` เป็น
  `command: tunnel --no-autoupdate --url http://app:3000` และลบ `TUNNEL_TOKEN`
  แล้วเปิด Logs ของ `ktech-tunnel` จะเห็นลิงก์ `https://xxxx.trycloudflare.com`
  ลิงก์นี้เปลี่ยนทุกครั้งที่รีสตาร์ต ใช้ทดสอบได้ แต่ไม่เหมาะใช้งานจริง
- **ใช้งานจริง:** ซื้อโดเมน (ราว 300–500 บาท/ปี) แล้วย้าย DNS ไป Cloudflare จากนั้นทำขั้นที่ 1

---

## แก้ปัญหา

| อาการ | ทำอย่างไร |
|---|---|
| ดึงอิมเมจไม่ได้ / unauthorized | ตรวจ Registry ghcr.io และ token ว่ามีสิทธิ์ `read:packages` และยังไม่หมดอายุ |
| `ktech-app` เปิดแล้วปิดเอง | ดู Logs ถ้าเห็น `db-init failed` ให้ตรวจรหัสฐานข้อมูล 3 จุดว่าตรงกัน |
| container ปิดเองพร้อม code 139 หรือ "page size" | เป็นข้อจำกัดของเคอร์เนล NAS บางรุ่น ส่ง Logs มาให้ดู |
| เข้าจากข้างนอกไม่ได้ | ดู Logs ของ `ktech-tunnel` ต้องมี "Registered tunnel connection" และ Public Hostname ต้องเป็น `app:3000` |
| ช้าเมื่อคนใช้เยอะ | NAS แรม 2GB มีขีดจำกัด พิจารณาเพิ่มแรมหรือย้ายไป VPS (ใช้ไฟล์ชุดเดิม) |

หลังย้ายเสร็จและเลิกใช้ Render แล้ว ต้องเปลี่ยนที่อยู่เซิร์ฟเวอร์ในโปรแกรม KTec-Remote.exe และตัวเชื่อม Archicad ให้เป็นโดเมนใหม่ด้วย (ตอนนี้ยังชี้ไปที่ ktech-erp.onrender.com)
