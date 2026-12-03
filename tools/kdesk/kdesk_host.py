"""K Tec Remote (KDesk host): the computer that is being viewed / controlled.

- connects out to the relay built into the K Tec ERP site (works behind NAT, no port forwarding)
- shows a 9-digit ID and a password in a small window
- checks the viewer's password itself, then ASKS THE LOCAL USER before allowing access
- streams the screen as JPEG frames and applies mouse / keyboard events

Shipped as one file, KTec-Remote.exe (PyInstaller, see .github/workflows/kdesk-exe.yml).
Run from source:  python kdesk_host.py   (--server to use another relay, --console for no window)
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
import os
import queue
import threading
import time
from pathlib import Path

import mss
from PIL import Image
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

DEFAULT_SERVER = "wss://ktech-erp.onrender.com/kdesk/ws"
APP_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "KTecRemote"
CONFIG = APP_DIR / "kdesk_host.json"


def load_config() -> dict:
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(cfg: dict) -> None:
    try:
        APP_DIR.mkdir(parents=True, exist_ok=True)
        CONFIG.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    except OSError:
        pass


def random_password(n: int = 8) -> str:
    alphabet = string.ascii_lowercase + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(n))


def normalize_server(url: str) -> str:
    """Accept 'host:port', 'http(s)://host' or a full ws(s):// URL and return the relay websocket URL."""
    url = url.strip().rstrip("/")
    if url.startswith("https://"):
        url = "wss://" + url[8:]
    elif url.startswith("http://"):
        url = "ws://" + url[7:]
    elif not url.startswith(("ws://", "wss://")):
        url = "ws://" + url
    scheme, rest = url.split("://", 1)
    if "/" not in rest:
        url += "/kdesk/ws"  # the relay built into the ERP site
    return url


def fmt_id(i: str) -> str:
    return f"{i[:3]} {i[3:6]} {i[6:]}"


# ------------------------------------------------------------------ window
class Window:
    """Small Tk window: shows ID, password and status; asks for consent. Tk runs on the main thread,
    the network loop on a worker thread, so calls from the worker go through a queue."""

    def __init__(self, on_close_session):
        import tkinter as tk
        self.tk = tk
        self.q: queue.Queue = queue.Queue()
        self.on_close_session = on_close_session
        r = self.root = tk.Tk()
        r.title("K Tec Remote Support")
        r.resizable(False, False)
        r.configure(bg="white", padx=28, pady=22)
        font = ("Segoe UI", 10)
        tk.Label(r, text="ให้ผู้ช่วยเหลือกรอก ID และรหัสผ่านนี้", bg="white", fg="#475569", font=font).pack(anchor="w")
        tk.Label(r, text="ID", bg="white", fg="#64748b", font=("Segoe UI", 9)).pack(anchor="w", pady=(14, 0))
        self.id_var = tk.StringVar(value="กำลังเชื่อมต่อ...")
        tk.Entry(r, textvariable=self.id_var, font=("Segoe UI", 22, "bold"), width=14, relief="flat",
                 readonlybackground="white", fg="#0f172a", state="readonly").pack(anchor="w")
        tk.Label(r, text="รหัสผ่าน", bg="white", fg="#64748b", font=("Segoe UI", 9)).pack(anchor="w", pady=(8, 0))
        self.pw_var = tk.StringVar(value="")
        tk.Entry(r, textvariable=self.pw_var, font=("Consolas", 18), width=14, relief="flat",
                 readonlybackground="white", fg="#0f172a", state="readonly").pack(anchor="w")
        self.status_var = tk.StringVar(value="")
        self.status = tk.Label(r, textvariable=self.status_var, bg="white", fg="#475569", font=font,
                               wraplength=320, justify="left")
        self.status.pack(anchor="w", pady=(14, 0))
        self.end_btn = tk.Button(r, text="ตัดการเชื่อมต่อ", command=self.on_close_session, font=font,
                                 bg="#dc2626", fg="white", relief="flat", padx=12, pady=4)
        tk.Label(r, text="ปิดหน้าต่างนี้ = หยุดให้เข้าเครื่อง", bg="white", fg="#94a3b8",
                 font=("Segoe UI", 8)).pack(anchor="w", pady=(12, 0))
        r.after(100, self._drain)

    def _drain(self) -> None:
        try:
            while True:
                fn = self.q.get_nowait()
                fn()
        except queue.Empty:
            pass
        self.root.after(100, self._drain)

    def call(self, fn) -> None:
        self.q.put(fn)

    def show_credentials(self, rid: str, password: str) -> None:
        self.call(lambda: (self.id_var.set(fmt_id(rid)), self.pw_var.set(password)))

    def set_status(self, text: str, live: bool = False) -> None:
        def apply():
            self.status_var.set(text)
            self.status.configure(fg="#dc2626" if live else "#475569")
            if live:
                self.end_btn.pack(anchor="w", pady=(8, 0))
            else:
                self.end_btn.pack_forget()
        self.call(apply)

    def ask_consent(self, who: str) -> bool:
        """Blocks the calling (worker) thread until the user answers."""
        done = threading.Event()
        answer = [False]

        def ask():
            from tkinter import messagebox
            self.root.deiconify()
            self.root.attributes("-topmost", True)
            answer[0] = bool(messagebox.askyesno(
                "K Tec Remote - คำขอเชื่อมต่อ",
                f"มีคำขอเชื่อมต่อเข้าเครื่องนี้จาก {who}\nอนุญาตให้ดูและควบคุมหน้าจอหรือไม่?",
                parent=self.root))
            self.root.attributes("-topmost", False)
            done.set()
        self.call(ask)
        done.wait()
        return answer[0]


UI: Window | None = None


def status(text: str, live: bool = False) -> None:
    print(f"[KDesk] {text}")
    if UI:
        UI.set_status(text, live)


# ------------------------------------------------------------------ consent
def ask_consent_blocking(who: str) -> bool:
    if UI:
        return UI.ask_consent(who)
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
        self.loop: asyncio.AbstractEventLoop | None = None
        self.ws = None

    def end_session_threadsafe(self) -> None:
        """"ตัดการเชื่อมต่อ" button: drop the connection; the agent reconnects with the same ID."""
        if self.loop and self.ws:
            self.loop.call_soon_threadsafe(lambda: asyncio.ensure_future(self.ws.close()))

    async def run(self) -> None:
        self.loop = asyncio.get_running_loop()
        delay = 1
        while True:
            try:
                async with connect(self.a.server, max_size=8 * 1024 * 1024, ping_interval=20,
                                   open_timeout=60) as ws:
                    self.ws = ws
                    delay = 1
                    await self.serve(ws)
            except (OSError, ConnectionClosed, asyncio.TimeoutError) as exc:
                print(f"[KDesk] disconnected: {exc}")
            except Exception as exc:  # e.g. server answered with an error page while restarting
                print(f"[KDesk] connect error: {exc}")
            self.ws = None
            self.session = None
            self.stop_stream()
            status(f"ขาดการเชื่อมต่อกับเซิร์ฟเวอร์ กำลังลองใหม่ใน {delay} วินาที...")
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
                print("=" * 44)
                if UI:
                    UI.show_credentials(e["id"], self.password)
                status("พร้อมแล้ว รอผู้ช่วยเหลือเชื่อมต่อ")
            elif typ == "auth_request":
                asyncio.create_task(self.on_auth(ws, e))
            elif typ == "session_end":
                if e.get("session") in (None, self.session):
                    status("ผู้ช่วยเหลือออกจากการเชื่อมต่อแล้ว")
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
            status(f"กำลังถูกควบคุมโดย {who}", live=True)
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
    global UI
    ap = argparse.ArgumentParser(description="K Tec Remote (KDesk host)")
    ap.add_argument("--server", help=f"relay websocket URL (default {DEFAULT_SERVER})")
    ap.add_argument("--password", help="fixed password (default: random each start)")
    ap.add_argument("--unattended", action="store_true",
                    help="skip the consent dialog (only with a strong --password you set yourself)")
    ap.add_argument("--view-only", action="store_true", help="viewer can see but not control")
    ap.add_argument("--console", action="store_true", help="no window: print ID and password in the console")
    ap.add_argument("--fps", type=float, default=10)
    ap.add_argument("--quality", type=int, default=60, help="JPEG quality 1-95")
    ap.add_argument("--max-width", type=int, default=1600)
    ap.add_argument("--monitor", type=int, default=1, help="1 = primary monitor, 0 = all monitors")
    a = ap.parse_args()
    a.server = normalize_server(a.server or os.environ.get("KDESK_SERVER") or DEFAULT_SERVER)
    if a.unattended and (not a.password or len(a.password) < 10):
        sys.exit("--unattended ต้องตั้ง --password เองและยาวอย่างน้อย 10 ตัวอักษร")
    agent = Agent(a)

    if not a.console:
        try:
            UI = Window(agent.end_session_threadsafe)
        except Exception as exc:  # no display / no Tk: fall back to the console
            print(f"[KDesk] window unavailable ({exc}); using the console")
            UI = None
    if UI is None:
        try:
            asyncio.run(agent.run())
        except KeyboardInterrupt:
            print("\n[KDesk] ปิดแล้ว")
        return

    threading.Thread(target=lambda: asyncio.run(agent.run()), daemon=True).start()
    UI.root.mainloop()  # closing the window ends the program and every session


if __name__ == "__main__":
    main()
