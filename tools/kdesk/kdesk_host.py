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
