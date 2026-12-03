@echo off
setlocal EnableExtensions
rem ===================================================================
rem  K Tec Remote Support - one-file setup
rem  Built by scripts/build-kdesk-setup.mjs from tools/kdesk/*.py
rem  Do not edit the embedded Python below by hand.
rem ===================================================================
chcp 65001 >nul
title K Tec Remote Support
set "APPDIR=%LOCALAPPDATA%\KTecRemote"
if not exist "%APPDIR%" mkdir "%APPDIR%"

rem ---- unpack the embedded programs next to this setup's install folder
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$t=[IO.File]::ReadAllText('%~f0',[Text.Encoding]::UTF8);" ^
  "foreach($m in [regex]::Matches($t,'(?s)::'+'==FILE (\S+)\r?\n(.*?)::'+'==END')){" ^
  "[IO.File]::WriteAllText((Join-Path '%APPDIR%' $m.Groups[1].Value),$m.Groups[2].Value,(New-Object Text.UTF8Encoding $false))}"
if errorlevel 1 (
  echo Could not unpack files.
  pause
  exit /b 1
)

rem ---- find Python 3.10+, install it for this user if missing
set "PYCMD="
set "PY312=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
py -3 -c "import sys;sys.exit(sys.version_info<(3,10))" >nul 2>&1 && set "PYCMD=py -3"
if not defined PYCMD python -c "import sys;sys.exit(sys.version_info<(3,10))" >nul 2>&1 && set "PYCMD=python"
if not defined PYCMD if exist "%PY312%" set PYCMD="%PY312%"
if not defined PYCMD (
  echo Python not found. Installing Python 3.12 for this user...
  winget install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements
  if exist "%PY312%" set PYCMD="%PY312%"
)
if not defined PYCMD (
  echo Please install Python 3.10+ from https://www.python.org/downloads/ then run this setup again.
  pause
  exit /b 1
)

echo Installing required packages...
%PYCMD% -m pip install --user --quiet --disable-pip-version-check websockets mss pillow pynput

rem ---- choose what this computer is
set "MODE=%~1"
if not defined MODE (
  echo.
  echo  K Tec Remote Support
  echo  ------------------------------------------
  echo   1  This computer needs help  ^(show ID + password^)
  echo   2  Run the relay server on this computer
  echo.
  set /p "MODE=Choose 1 or 2 [1]: "
)
if "%MODE%"=="" set "MODE=1"
if /i "%MODE%"=="relay" set "MODE=2"

if "%MODE%"=="2" (
  call :shortcut "K Tec Remote Relay" relay
  %PYCMD% "%APPDIR%\kdesk_relay.py" --port 8765
) else (
  call :shortcut "K Tec Remote Support" host
  %PYCMD% "%APPDIR%\kdesk_host.py"
)
pause
exit /b 0

:shortcut
rem Desktop shortcut that re-runs this mode without the menu
if /i not "%~f0"=="%APPDIR%\KTec-Remote-Setup.cmd" copy /y "%~f0" "%APPDIR%\KTec-Remote-Setup.cmd" >nul 2>&1
powershell -NoProfile -Command ^
  "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('Desktop'),'%~1.lnk'));" ^
  "$s.TargetPath='%APPDIR%\KTec-Remote-Setup.cmd';$s.Arguments='%2';$s.WorkingDirectory='%APPDIR%';$s.Save()" >nul 2>&1
exit /b 0

::==FILE kdesk_host.py
"""KDesk host agent: the computer that is being viewed / controlled.

- connects out to the relay server (works behind NAT, no port forwarding)
- shows a 9-digit ID and a one-time password
- checks the viewer's password itself, then ASKS THE LOCAL USER before allowing access
- streams the screen as JPEG frames and applies mouse / keyboard events

Run:  python kdesk_host.py   (asks for the relay address once and remembers it)
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import io
import json
import secrets
import string
import sys
import threading
import time
from pathlib import Path

import mss
from PIL import Image
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

CONFIG = Path(__file__).with_name("kdesk_host.json")


def load_config() -> dict:
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(cfg: dict) -> None:
    try:
        CONFIG.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    except OSError:
        pass


def random_password(n: int = 8) -> str:
    alphabet = string.ascii_lowercase + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(n))


def normalize_server(url: str) -> str:
    """Accept 'host:port', 'http(s)://host' or 'ws(s)://host[/ws]' and return a ws(s)://.../ws URL."""
    url = url.strip().rstrip("/")
    if url.startswith("https://"):
        url = "wss://" + url[8:]
    elif url.startswith("http://"):
        url = "ws://" + url[7:]
    elif not url.startswith(("ws://", "wss://")):
        url = "ws://" + url
    scheme, rest = url.split("://", 1)
    if "/" not in rest:
        url += "/ws"
    return url


def fmt_id(i: str) -> str:
    return f"{i[:3]} {i[3:6]} {i[6:]}"


# ------------------------------------------------------------------ consent
def ask_consent_blocking(who: str) -> bool:
    question = f"มีคำขอเชื่อมต่อเข้าเครื่องนี้จาก {who}\nอนุญาตให้ดูและควบคุมหน้าจอหรือไม่?"
    try:
        import tkinter as tk
        from tkinter import messagebox
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        ok = messagebox.askyesno("KDesk - คำขอเชื่อมต่อ", question, parent=root)
        root.destroy()
        return bool(ok)
    except Exception:
        ans = input(f"\n{question} [y/N]: ")
        return ans.strip().lower() in ("y", "yes")


# -------------------------------------------------------------------- input
class InputInjector:
    def __init__(self, monitor: dict):
        from pynput.keyboard import Controller as KC, Key
        from pynput.mouse import Button, Controller as MC
        self.m, self.k, self.Key, self.Button = MC(), KC(), Key, Button
        self.mon = monitor
        self.buttons = {0: Button.left, 1: Button.middle, 2: Button.right}
        K = Key
        self.keys = {
            "Enter": K.enter, "Backspace": K.backspace, "Tab": K.tab, "Escape": K.esc,
            "Delete": K.delete, "Insert": getattr(K, "insert", K.delete), "Home": K.home, "End": K.end,
            "PageUp": K.page_up, "PageDown": K.page_down, "ArrowLeft": K.left, "ArrowRight": K.right,
            "ArrowUp": K.up, "ArrowDown": K.down, "Shift": K.shift, "Control": K.ctrl, "Alt": K.alt,
            "Meta": K.cmd, "CapsLock": K.caps_lock, " ": K.space,
        }
        for i in range(1, 13):
            self.keys[f"F{i}"] = getattr(K, f"f{i}")

    def _xy(self, e: dict) -> tuple[int, int]:
        x = self.mon["left"] + min(max(float(e["x"]), 0.0), 1.0) * (self.mon["width"] - 1)
        y = self.mon["top"] + min(max(float(e["y"]), 0.0), 1.0) * (self.mon["height"] - 1)
        return int(x), int(y)

    def _key(self, name: str):
        if name in self.keys:
            return self.keys[name]
        if len(name) == 1:
            return name
        return None

    def apply(self, e: dict) -> None:
        t = e.get("t")
        if t == "mm":
            self.m.position = self._xy(e)
        elif t in ("md", "mu"):
            self.m.position = self._xy(e)
            b = self.buttons.get(int(e.get("b", 0)), self.Button.left)
            (self.m.press if t == "md" else self.m.release)(b)
        elif t == "wh":
            self.m.scroll(0, -1 if float(e.get("dy", 0)) > 0 else 1)
        elif t in ("kd", "ku"):
            k = self._key(str(e.get("k", "")))
            if k is not None:
                (self.k.press if t == "kd" else self.k.release)(k)


# ------------------------------------------------------------------- screen
class Screen:
    def __init__(self, max_width: int, quality: int, monitor_index: int):
        self._local = threading.local()  # mss handles are per-thread (Windows GDI)
        self.mon = self._sct().monitors[monitor_index]
        self.max_width, self.quality = max_width, quality
        self.last_digest = b""

    def _sct(self):
        if not hasattr(self._local, "sct"):
            self._local.sct = mss.MSS() if hasattr(mss, "MSS") else mss.mss()
        return self._local.sct

    def grab(self, force: bool = False) -> bytes | None:
        shot = self._sct().grab(self.mon)
        digest = hashlib.blake2b(shot.bgra, digest_size=16).digest()
        if digest == self.last_digest and not force:
            return None
        self.last_digest = digest
        img = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
        if img.width > self.max_width:
            img = img.resize((self.max_width, round(img.height * self.max_width / img.width)),
                             Image.Resampling.BILINEAR)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=self.quality)
        return buf.getvalue()


# -------------------------------------------------------------------- agent
class Agent:
    def __init__(self, args):
        self.a = args
        self.cfg = load_config()
        self.password = args.password or self.cfg.get("password") or random_password()
        self.session: str | None = None
        self.stream_task: asyncio.Task | None = None
        self.screen = Screen(args.max_width, args.quality, args.monitor)
        self.injector: InputInjector | None = None

    async def run(self) -> None:
        delay = 1
        while True:
            try:
                async with connect(self.a.server, max_size=8 * 1024 * 1024, ping_interval=20) as ws:
                    delay = 1
                    await self.serve(ws)
            except (OSError, ConnectionClosed) as exc:
                print(f"[KDesk] ขาดการเชื่อมต่อกับเซิร์ฟเวอร์ ({exc}); ลองใหม่ใน {delay} วินาที")
            self.stop_stream()
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)

    async def serve(self, ws) -> None:
        await ws.send(json.dumps({"type": "host_hello", "id": self.cfg.get("id")}))
        async for msg in ws:
            if isinstance(msg, bytes):
                continue
            e = json.loads(msg)
            typ = e.get("type")
            if typ == "host_ok":
                self.cfg["id"] = e["id"]
                save_config(self.cfg)
                print("=" * 44)
                print(f"  KDesk ID     : {fmt_id(e['id'])}")
                print(f"  รหัสผ่าน      : {self.password}")
                print("  ให้คนที่จะเข้ามาช่วยกรอก ID + รหัสผ่านนี้")
                print("=" * 44)
            elif typ == "auth_request":
                asyncio.create_task(self.on_auth(ws, e))
            elif typ == "session_end":
                if e.get("session") in (None, self.session):
                    print("[KDesk] ผู้ควบคุมออกจากการเชื่อมต่อแล้ว")
                    self.session = None
                    self.stop_stream()
            elif "t" in e and self.session:
                if e["t"] == "refresh":
                    self.screen.last_digest = b""
                elif not self.a.view_only:
                    try:
                        if self.injector is None:
                            self.injector = InputInjector(self.screen.mon)
                        self.injector.apply(e)
                    except Exception as exc:  # never crash on a bad event
                        print("[KDesk] input error:", exc)

    async def on_auth(self, ws, e: dict) -> None:
        sid = e["session"]
        good = hmac.compare_digest(str(e.get("password", "")).encode(), self.password.encode())
        if not good:
            print(f"[KDesk] รหัสผ่านผิดจาก {e.get('viewer_addr')}")
            await ws.send(json.dumps({"type": "auth_result", "session": sid, "ok": False,
                                      "reason": "bad_password"}))
            return
        if self.session is not None:
            await ws.send(json.dumps({"type": "auth_result", "session": sid, "ok": False, "reason": "busy"}))
            return
        who = f"{e.get('viewer_name') or 'ผู้ใช้'} ({e.get('viewer_addr')})"
        ok = True if self.a.unattended else await asyncio.to_thread(ask_consent_blocking, who)
        await ws.send(json.dumps({"type": "auth_result", "session": sid, "ok": ok,
                                  "reason": "" if ok else "denied"}))
        if ok:
            self.session = sid
            print(f"[KDesk] >>> กำลังถูกควบคุมโดย {who}  (ปิดโปรแกรมนี้เพื่อตัดการเชื่อมต่อ)")
            mon = self.screen.mon
            await ws.send(json.dumps({"type": "screen_info", "w": mon["width"], "h": mon["height"],
                                      "view_only": self.a.view_only}))
            self.screen.last_digest = b""
            self.stop_stream()
            self.stream_task = asyncio.create_task(self.stream(ws))

    async def stream(self, ws) -> None:
        interval = 1.0 / self.a.fps
        try:
            while self.session:
                t0 = time.monotonic()
                frame = await asyncio.to_thread(self.screen.grab)
                if frame:
                    await ws.send(b"F" + frame)
                await asyncio.sleep(max(0.0, interval - (time.monotonic() - t0)))
        except ConnectionClosed:
            pass

    def stop_stream(self) -> None:
        if self.stream_task:
            self.stream_task.cancel()
            self.stream_task = None


def main() -> None:
    ap = argparse.ArgumentParser(description="KDesk host agent")
    ap.add_argument("--server", help="relay websocket URL, e.g. ws://192.168.1.10:8765/ws or wss://relay.example.com/ws "
                                     "(remembered in kdesk_host.json)")
    ap.add_argument("--password", help="fixed password (default: random each start)")
    ap.add_argument("--unattended", action="store_true",
                    help="skip the consent dialog (only with a strong --password you set yourself)")
    ap.add_argument("--view-only", action="store_true", help="viewer can see but not control")
    ap.add_argument("--fps", type=float, default=10)
    ap.add_argument("--quality", type=int, default=60, help="JPEG quality 1-95")
    ap.add_argument("--max-width", type=int, default=1600)
    ap.add_argument("--monitor", type=int, default=1, help="1 = primary monitor, 0 = all monitors")
    a = ap.parse_args()
    cfg = load_config()
    if not a.server:
        a.server = cfg.get("server") or input("ที่อยู่ Relay server (Enter = ws://127.0.0.1:8765/ws): ").strip() \
            or "ws://127.0.0.1:8765/ws"
    a.server = normalize_server(a.server)
    if cfg.get("server") != a.server:
        cfg["server"] = a.server
        save_config(cfg)
    if a.unattended and (not a.password or len(a.password) < 10):
        sys.exit("--unattended ต้องตั้ง --password เองและยาวอย่างน้อย 10 ตัวอักษร")
    try:
        asyncio.run(Agent(a).run())
    except KeyboardInterrupt:
        print("\n[KDesk] ปิดแล้ว")


if __name__ == "__main__":
    main()
::==END
::==FILE kdesk_relay.py
"""KDesk relay server.

Role (same idea as a remote-desktop "relay"): hosts register and get a 9-digit ID,
viewers ask for a host by ID + password, the host itself checks the password and
asks its user for consent, then the server just pipes messages between the two.

In K Tec ERP the viewer is built in (ตั้งค่า > รีโมตช่วยเหลือ); a standalone viewer
folder next to this file (../viewer) is served too, when present.

Run:  python kdesk_relay.py --port 8765
TLS:  python kdesk_relay.py --port 443 --cert cert.pem --key key.pem
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import mimetypes
import secrets
import ssl
import time
from dataclasses import dataclass, field
from pathlib import Path

from websockets.asyncio.server import ServerConnection, serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

log = logging.getLogger("kdesk.relay")

VIEWER_DIR = (Path(__file__).resolve().parent.parent / "viewer").resolve()
MAX_FAILS = 5          # wrong passwords before a host is locked
LOCK_SECONDS = 60      # how long the lock lasts
AUTH_TIMEOUT = 60      # seconds the host has to answer (consent dialog)


@dataclass
class Host:
    id: str
    ws: ServerConnection
    peer: ServerConnection | None = None      # viewer currently paired
    pending: dict = field(default_factory=dict)  # session -> viewer ws
    fails: int = 0
    locked_until: float = 0.0


hosts: dict[str, Host] = {}
viewer_to_host: dict[ServerConnection, Host] = {}


def new_id() -> str:
    while True:
        i = str(secrets.randbelow(900_000_000) + 100_000_000)
        if i not in hosts:
            return i


async def send_json(ws: ServerConnection, obj: dict) -> None:
    try:
        await ws.send(json.dumps(obj))
    except ConnectionClosed:
        pass


# ---------------------------------------------------------------- host side
async def handle_host(ws: ServerConnection, hello: dict) -> None:
    wanted = str(hello.get("id") or "")
    hid = wanted if (wanted.isdigit() and len(wanted) == 9 and wanted not in hosts) else new_id()
    host = Host(hid, ws)
    hosts[hid] = host
    log.info("host %s online from %s", hid, ws.remote_address)
    await send_json(ws, {"type": "host_ok", "id": hid})
    try:
        async for msg in ws:
            if isinstance(msg, bytes):
                if host.peer:
                    try:
                        await host.peer.send(msg)
                    except ConnectionClosed:
                        pass
                continue
            data = json.loads(msg)
            if data.get("type") == "auth_result":
                await on_auth_result(host, data)
            elif host.peer:
                await send_json(host.peer, data)
    finally:
        log.info("host %s offline", hid)
        hosts.pop(hid, None)
        for v in list(host.pending.values()) + ([host.peer] if host.peer else []):
            viewer_to_host.pop(v, None)
            await send_json(v, {"type": "peer_left", "reason": "host_offline"})
            await v.close()


async def on_auth_result(host: Host, data: dict) -> None:
    viewer = host.pending.pop(data.get("session"), None)
    if viewer is None:
        return
    if data.get("ok"):
        if host.peer is not None:  # someone else got in first
            await send_json(viewer, {"type": "auth_fail", "reason": "busy"})
            await send_json(host.ws, {"type": "session_end", "session": data.get("session")})
            return
        host.fails = 0
        host.peer = viewer
        viewer_to_host[viewer] = host
        await send_json(viewer, {"type": "auth_ok"})
        log.info("session started on host %s", host.id)
    else:
        reason = data.get("reason", "denied")
        if reason == "bad_password":
            host.fails += 1
            if host.fails >= MAX_FAILS:
                host.locked_until = time.monotonic() + LOCK_SECONDS
                host.fails = 0
        await send_json(viewer, {"type": "auth_fail", "reason": reason})
        await viewer.close()


# -------------------------------------------------------------- viewer side
async def handle_viewer(ws: ServerConnection, hello: dict) -> None:
    hid = str(hello.get("id", "")).replace(" ", "")
    host = hosts.get(hid)
    if host is None:
        await send_json(ws, {"type": "auth_fail", "reason": "not_found"})
        return
    if time.monotonic() < host.locked_until:
        await send_json(ws, {"type": "auth_fail", "reason": "locked"})
        return
    if host.peer is not None:
        await send_json(ws, {"type": "auth_fail", "reason": "busy"})
        return

    session = secrets.token_hex(8)
    host.pending[session] = ws
    await send_json(host.ws, {
        "type": "auth_request",
        "session": session,
        "password": str(hello.get("password", "")),
        "viewer_addr": str(ws.remote_address[0]) if ws.remote_address else "?",
        "viewer_name": str(hello.get("name", ""))[:40],
    })
    await send_json(ws, {"type": "waiting"})

    async def expire():
        await asyncio.sleep(AUTH_TIMEOUT)
        if host.pending.pop(session, None) is ws:
            await send_json(ws, {"type": "auth_fail", "reason": "timeout"})
            await ws.close()
    timer = asyncio.create_task(expire())

    try:
        async for msg in ws:
            h = viewer_to_host.get(ws)
            if h is None or h.peer is not ws:
                continue  # not authorised yet: drop input
            try:
                await h.ws.send(msg)
            except ConnectionClosed:
                break
    finally:
        timer.cancel()
        host.pending.pop(session, None)
        h = viewer_to_host.pop(ws, None)
        if h is not None and h.peer is ws:
            h.peer = None
            await send_json(h.ws, {"type": "session_end", "session": session})
            log.info("session ended on host %s", h.id)


async def handler(ws: ServerConnection) -> None:
    try:
        hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
    except Exception:
        return
    role = hello.get("type")
    if role == "host_hello":
        await handle_host(ws, hello)
    elif role == "viewer_hello":
        await handle_viewer(ws, hello)


# ------------------------------------------------------------ static files
def process_request(connection: ServerConnection, request: Request) -> Response | None:
    path = request.path.split("?", 1)[0]
    if path == "/ws":
        return None  # websocket upgrade
    if path == "/":
        path = "/index.html"
    target = (VIEWER_DIR / path.lstrip("/")).resolve()
    if not target.is_file() or VIEWER_DIR not in target.parents:
        return connection.respond(404, "Not found\n")
    body = target.read_bytes()
    ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    if ctype.startswith("text/") or ctype.endswith("javascript"):
        ctype += "; charset=utf-8"
    headers = Headers({"Content-Type": ctype, "Content-Length": str(len(body)),
                       "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"})
    return Response(200, "OK", headers, body)


async def main() -> None:
    ap = argparse.ArgumentParser(description="KDesk relay server")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--cert", help="TLS certificate (PEM) to serve https/wss")
    ap.add_argument("--key", help="TLS private key (PEM)")
    a = ap.parse_args()
    ctx = None
    if a.cert:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(a.cert, a.key)
    async with serve(handler, a.host, a.port, ssl=ctx, process_request=process_request,
                     max_size=8 * 1024 * 1024, ping_interval=20):
        scheme = "https" if ctx else "http"
        log.info("KDesk relay on %s://%s:%d  (viewer at /, websocket at /ws)", scheme, a.host, a.port)
        await asyncio.Future()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
::==END
