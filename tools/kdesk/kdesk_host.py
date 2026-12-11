"""K Tec Remote (KDesk host): the computer that is being viewed / controlled.

- connects out to the relay built into the K Tec ERP site (works behind NAT, no port forwarding)
- shows a 9-digit ID and a password in a small window
- checks the viewer's password itself, then ASKS THE LOCAL USER before allowing access
- streams the screen as JPEG: a full frame first, then only the parts that changed ("patches"),
  never more than 3 frames ahead of the viewer (it acks each one) so the picture stays live
- sends the mouse pointer position separately, so the viewer sees it move smoothly
- applies mouse / keyboard events (Windows: SendInput, so Thai text and shortcuts work)

Shipped as one file, KTec-Remote.exe (PyInstaller, see .github/workflows/kdesk-exe.yml).
Run from source:  python kdesk_host.py   (--server to use another relay, --console for no window)
"""
from __future__ import annotations

import argparse
import asyncio
import hmac
import io
import json
import secrets
import string
import struct
import sys
import os
import queue
import threading
import time
from pathlib import Path

import mss
from PIL import Image, ImageChops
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


MIN_PASSWORD_LEN = 8  # the relay refuses anything shorter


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
        self.raw_id = ""
        row = tk.Frame(r, bg="white")
        row.pack(anchor="w", fill="x")
        tk.Entry(row, textvariable=self.id_var, font=("Segoe UI", 22, "bold"), width=12, relief="flat",
                 readonlybackground="white", fg="#0f172a", state="readonly").pack(side="left")
        self.id_copy = self._copy_button(row, lambda: self.raw_id)
        tk.Label(r, text="รหัสผ่าน", bg="white", fg="#64748b", font=("Segoe UI", 9)).pack(anchor="w", pady=(8, 0))
        self.pw_var = tk.StringVar(value="")
        row = tk.Frame(r, bg="white")
        row.pack(anchor="w", fill="x")
        tk.Entry(row, textvariable=self.pw_var, font=("Consolas", 18), width=12, relief="flat",
                 readonlybackground="white", fg="#0f172a", state="readonly").pack(side="left")
        self.pw_copy = self._copy_button(row, lambda: self.pw_var.get())
        self.status_var = tk.StringVar(value="")
        self.status = tk.Label(r, textvariable=self.status_var, bg="white", fg="#475569", font=font,
                               wraplength=320, justify="left")
        self.status.pack(anchor="w", pady=(14, 0))
        self.end_btn = tk.Button(r, text="ตัดการเชื่อมต่อ", command=self.on_close_session, font=font,
                                 bg="#dc2626", fg="white", relief="flat", padx=12, pady=4)
        tk.Label(r, text="ปิดหน้าต่างนี้ = หยุดให้เข้าเครื่อง", bg="white", fg="#94a3b8",
                 font=("Segoe UI", 8)).pack(anchor="w", pady=(12, 0))
        r.after(100, self._drain)

    def _copy_button(self, parent, get_value):
        """A "คัดลอก" button beside a field: puts the value on the clipboard, then shows
        "คัดลอกแล้ว ✓" for a moment."""
        tk = self.tk
        btn = tk.Button(parent, text="คัดลอก", font=("Segoe UI", 9), bg="#f1f5f9", fg="#0f172a",
                        activebackground="#e2e8f0", relief="flat", padx=10, pady=2, cursor="hand2")

        def copy():
            value = get_value()
            if not value:
                return
            self.root.clipboard_clear()
            self.root.clipboard_append(value)
            self.root.update()  # keep the clipboard filled after the click on Windows
            btn.configure(text="คัดลอกแล้ว ✓", bg="#dcfce7", fg="#166534")
            if getattr(btn, "_reset", None):
                self.root.after_cancel(btn._reset)
            btn._reset = self.root.after(
                1500, lambda: btn.configure(text="คัดลอก", bg="#f1f5f9", fg="#0f172a"))

        btn.configure(command=copy)
        btn.pack(side="left", padx=(10, 0))
        return btn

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
        def apply():
            self.raw_id = rid
            self.id_var.set(fmt_id(rid))
            self.pw_var.set(password)
        self.call(apply)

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
IS_WIN = sys.platform == "win32"

if IS_WIN:
    import ctypes
    from ctypes import wintypes

    _ULONG_PTR = ctypes.c_size_t

    class _MOUSEINPUT(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", _ULONG_PTR)]

    class _KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", _ULONG_PTR)]

    class _HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]

    class _INPUTUNION(ctypes.Union):
        _fields_ = [("mi", _MOUSEINPUT), ("ki", _KEYBDINPUT), ("hi", _HARDWAREINPUT)]

    class _INPUT(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int)
    _user32.SetCursorPos.argtypes = (ctypes.c_int, ctypes.c_int)
    _user32.GetCursorPos.argtypes = (ctypes.POINTER(wintypes.POINT),)
    _user32.MapVirtualKeyW.argtypes = (wintypes.UINT, wintypes.UINT)
    _user32.VkKeyScanW.argtypes = (wintypes.WCHAR,)
    _user32.VkKeyScanW.restype = ctypes.c_short


def make_dpi_aware() -> None:
    """Screen capture, cursor position and SendInput must all use real pixels on scaled displays."""
    if not IS_WIN:
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def cursor_pos() -> tuple[int, int] | None:
    try:
        if IS_WIN:
            pt = wintypes.POINT()
            if _user32.GetCursorPos(ctypes.byref(pt)):
                return pt.x, pt.y
            return None
        from pynput.mouse import Controller
        x, y = Controller().position
        return int(x), int(y)
    except Exception:
        return None


# Named keys (KeyboardEvent.key) -> (virtual-key code, extended key?)
NAMED_VK = {
    "Enter": (0x0D, False), "Backspace": (0x08, False), "Tab": (0x09, False), "Escape": (0x1B, False),
    " ": (0x20, False), "CapsLock": (0x14, False), "Pause": (0x13, False), "PrintScreen": (0x2C, True),
    "ScrollLock": (0x91, False), "NumLock": (0x90, True), "ContextMenu": (0x5D, True),
    "Insert": (0x2D, True), "Delete": (0x2E, True), "Home": (0x24, True), "End": (0x23, True),
    "PageUp": (0x21, True), "PageDown": (0x22, True), "ArrowLeft": (0x25, True),
    "ArrowUp": (0x26, True), "ArrowRight": (0x27, True), "ArrowDown": (0x28, True),
}
for _i in range(1, 13):
    NAMED_VK[f"F{_i}"] = (0x6F + _i, False)
# Modifiers by KeyboardEvent.code (left / right are different keys)
MODIFIER_VK = {
    "ShiftLeft": (0xA0, False), "ShiftRight": (0xA1, False),
    "ControlLeft": (0xA2, False), "ControlRight": (0xA3, True),
    "AltLeft": (0xA4, False), "AltRight": (0xA5, True),
    "MetaLeft": (0x5B, True), "MetaRight": (0x5C, True), "OSLeft": (0x5B, True), "OSRight": (0x5C, True),
}
MODIFIER_BY_KEY = {"Shift": "ShiftLeft", "Control": "ControlLeft", "Alt": "AltLeft", "Meta": "MetaLeft"}
IGNORED_KEYS = {"Dead", "Unidentified", "Process", "AltGraph", "Compose"}


def code_vk(code: str, char: str) -> int | None:
    """Virtual key for a printable key while Ctrl / Alt / Win is held (Ctrl+C, Ctrl+V...):
    take the physical key, so it works whatever keyboard language either side is using."""
    if code.startswith("Key") and len(code) == 4:
        return ord(code[3])
    if code.startswith("Digit") and len(code) == 6:
        return ord(code[5])
    if IS_WIN and char:
        r = _user32.VkKeyScanW(char)
        if r != -1:
            return r & 0xFF
    return None


class WinInjector:
    """Mouse and keyboard through SendInput. Printable characters go in as Unicode, so whatever the
    helper types (Thai or English) appears as typed, whatever language the computer is set to."""

    BTN = {0: (0x0002, 0x0004), 1: (0x0020, 0x0040), 2: (0x0008, 0x0010)}

    def __init__(self, monitor: dict):
        self.mon = monitor
        self.mods: set[str] = set()       # modifier codes held down
        self.down: dict[str, tuple[int, bool]] = {}  # code -> vk pressed as a virtual key
        self.buttons: set[int] = set()

    def _send(self, *inputs) -> None:
        arr = (_INPUT * len(inputs))(*inputs)
        _user32.SendInput(len(inputs), arr, ctypes.sizeof(_INPUT))

    def _mouse(self, flags: int, data: int = 0):
        i = _INPUT(type=0)
        i.u.mi = _MOUSEINPUT(0, 0, data & 0xFFFFFFFF, flags, 0, 0)
        return i

    def _vk(self, vk: int, up: bool, ext: bool = False):
        i = _INPUT(type=1)
        flags = (0x0002 if up else 0) | (0x0001 if ext else 0)
        i.u.ki = _KEYBDINPUT(vk, _user32.MapVirtualKeyW(vk, 0), flags, 0, 0)
        return i

    def _uni(self, ch: str, up: bool) -> list:
        units = ch.encode("utf-16-le")  # characters beyond U+FFFF go as two UTF-16 units
        out = []
        for k in range(0, len(units), 2):
            i = _INPUT(type=1)
            i.u.ki = _KEYBDINPUT(0, int.from_bytes(units[k:k + 2], "little"),
                                 0x0004 | (0x0002 if up else 0), 0, 0)
            out.append(i)
        return out

    def _move(self, e: dict) -> None:
        x = self.mon["left"] + min(max(float(e["x"]), 0.0), 1.0) * (self.mon["width"] - 1)
        y = self.mon["top"] + min(max(float(e["y"]), 0.0), 1.0) * (self.mon["height"] - 1)
        _user32.SetCursorPos(int(round(x)), int(round(y)))

    def release_all(self) -> None:
        ups = [self._vk(vk, True, ext) for vk, ext in self.down.values()]
        ups += [self._vk(MODIFIER_VK[c][0], True, MODIFIER_VK[c][1]) for c in self.mods]
        ups += [self._mouse(self.BTN[b][1]) for b in self.buttons]
        self.down.clear()
        self.mods.clear()
        self.buttons.clear()
        if ups:
            self._send(*ups)

    def apply(self, e: dict) -> None:
        t = e.get("t")
        if t == "mm":
            self._move(e)
        elif t in ("md", "mu"):
            self._move(e)
            b = int(e.get("b", 0))
            if b not in self.BTN:
                return
            if t == "md":
                self.buttons.add(b)
            else:
                self.buttons.discard(b)
            self._send(self._mouse(self.BTN[b][0 if t == "md" else 1]))
        elif t == "wh":
            dy, dx = float(e.get("dy", 0)), float(e.get("dx", 0))
            # browsers give ~100 px per wheel notch; Windows wants 120 per notch
            if dy:
                self._send(self._mouse(0x0800, int(max(-2400, min(2400, -dy * 1.2)))))
            if dx:
                self._send(self._mouse(0x1000, int(max(-2400, min(2400, dx * 1.2)))))
        elif t in ("kd", "ku"):
            self._key(str(e.get("k", "")), str(e.get("c", "")), t == "ku")
        elif t == "release_all":
            self.release_all()

    def _key(self, key: str, code: str, up: bool) -> None:
        if key in IGNORED_KEYS or not key:
            return
        mod = code if code in MODIFIER_VK else MODIFIER_BY_KEY.get(key)
        if mod:
            vk, ext = MODIFIER_VK[mod]
            (self.mods.discard if up else self.mods.add)(mod)
            self._send(self._vk(vk, up, ext))
            return
        if up and code in self.down:  # release exactly what was pressed
            vk, ext = self.down.pop(code)
            self._send(self._vk(vk, True, ext))
            return
        if key in NAMED_VK:
            vk, ext = NAMED_VK[key]
            if up:
                self._send(self._vk(vk, True, ext))
            else:
                self.down[code or key] = (vk, ext)
                self._send(self._vk(vk, False, ext))
            return
        if len(key) != 1:
            return
        shortcut = self.mods & {"ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft",
                                "MetaRight", "OSLeft", "OSRight"}
        if shortcut:
            vk = code_vk(code, key)
            if vk is not None and not up:
                self.down[code or key] = (vk, False)
                self._send(self._vk(vk, False))
            return
        if not up:  # plain character: type it as Unicode (down + up together)
            self._send(*self._uni(key, False), *self._uni(key, True))


class PynputInjector:
    """Fallback for running from source on macOS / Linux."""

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

    def release_all(self) -> None:
        pass

    def apply(self, e: dict) -> None:
        t = e.get("t")
        if t == "mm":
            self.m.position = self._xy(e)
        elif t in ("md", "mu"):
            self.m.position = self._xy(e)
            b = self.buttons.get(int(e.get("b", 0)), self.Button.left)
            (self.m.press if t == "md" else self.m.release)(b)
        elif t == "wh":
            dy = float(e.get("dy", 0))
            if dy:
                self.m.scroll(0, -1 if dy > 0 else 1)
        elif t in ("kd", "ku"):
            name = str(e.get("k", ""))
            k = self.keys.get(name) or (name if len(name) == 1 else None)
            if k is not None:
                (self.k.press if t == "kd" else self.k.release)(k)


def make_injector(monitor: dict):
    return WinInjector(monitor) if IS_WIN else PynputInjector(monitor)


# ------------------------------------------------------------------- screen
BAND = 64     # rows compared at a time when looking for what changed
ALIGN = 16    # JPEG works in 8x8 / 16x16 blocks: align patches so their edges stay clean


def changed_boxes(prev: Image.Image, cur: Image.Image) -> list[tuple[int, int, int, int]]:
    """Rectangles (x0, y0, x1, y1) that differ between two same-size images, one per run of
    changed bands, each aligned to ALIGN pixels."""
    w, h = cur.size
    diff = ImageChops.difference(prev, cur)
    boxes: list[list[int]] = []
    last_band_changed = False
    for y0 in range(0, h, BAND):
        y1 = min(h, y0 + BAND)
        bb = diff.crop((0, y0, w, y1)).getbbox()
        if not bb:
            last_band_changed = False
            continue
        x0, by0, x1, by1 = bb[0], y0 + bb[1], bb[2], y0 + bb[3]
        if last_band_changed:
            box = boxes[-1]
            box[0], box[2], box[3] = min(box[0], x0), max(box[2], x1), by1
        else:
            boxes.append([x0, by0, x1, by1])
        last_band_changed = by1 == y1
    out = []
    for x0, y0, x1, y1 in boxes:
        x0, y0 = x0 // ALIGN * ALIGN, y0 // ALIGN * ALIGN
        x1, y1 = min(w, -(-x1 // ALIGN) * ALIGN), min(h, -(-y1 // ALIGN) * ALIGN)
        out.append((x0, y0, x1, y1))
    return out


class Screen:
    def __init__(self, max_width: int, quality: int, monitor_index: int):
        self._local = threading.local()  # mss handles are per-thread (Windows GDI)
        self.mon = self._sct().monitors[monitor_index]
        self.max_width, self.quality = max_width, quality
        self.prev: Image.Image | None = None
        self.size = (self.mon["width"], self.mon["height"])
        self.patched_at = 0.0  # when patches were last sent; 0 = picture is clean

    def _sct(self):
        if not hasattr(self._local, "sct"):
            self._local.sct = mss.MSS() if hasattr(mss, "MSS") else mss.mss()
        return self._local.sct

    def reset(self) -> None:
        """Next grab sends a whole frame."""
        self.prev = None

    def _jpeg(self, img: Image.Image, quality: int | None = None) -> bytes:
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=quality or self.quality)
        return buf.getvalue()

    def grab(self) -> bytes | None:
        """b"F"+jpeg for a whole frame, b"P"+patches for the changed parts, None when nothing changed.
        Patch message: "P", count (u16), then per patch x, y (u16) + length (u32) + jpeg bytes."""
        shot = self._sct().grab(self.mon)
        img = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
        if img.width > self.max_width:
            img = img.resize((self.max_width, round(img.height * self.max_width / img.width)),
                             Image.Resampling.BILINEAR)
        prev, self.prev = self.prev, img
        self.size = img.size
        if prev is None or prev.size != img.size:
            return b"F" + self._jpeg(img)
        boxes = changed_boxes(prev, img)
        if not boxes:
            # Patches leave faint JPEG edges behind; once the screen is still, send one sharp frame.
            if self.patched_at and time.monotonic() - self.patched_at > 0.8:
                self.patched_at = 0.0
                return b"F" + self._jpeg(img, min(85, self.quality + 10))
            return None
        self.patched_at = time.monotonic()
        area = sum((x1 - x0) * (y1 - y0) for x0, y0, x1, y1 in boxes)
        if area > 0.6 * img.width * img.height:
            return b"F" + self._jpeg(img)
        parts = [b"P", struct.pack("<H", len(boxes))]
        for x0, y0, x1, y1 in boxes:
            data = self._jpeg(img.crop((x0, y0, x1, y1)))
            parts.append(struct.pack("<HHI", x0, y0, len(data)))
            parts.append(data)
        return b"".join(parts)


# -------------------------------------------------------------------- agent
class Agent:
    def __init__(self, args):
        self.a = args
        self.cfg = load_config()
        saved = str(self.cfg.get("password") or "")
        # A short password saved by an older version is replaced by a random one
        self.password = args.password or (saved if len(saved) >= MIN_PASSWORD_LEN else "") or random_password()
        self.session: str | None = None
        self.stream_task: asyncio.Task | None = None
        self.cursor_task: asyncio.Task | None = None
        self.screen = Screen(args.max_width, args.quality, args.monitor)
        self.injector = None
        self.inflight = 0  # frames sent that the viewer has not drawn yet
        self.helper_moved_at = 0.0  # the viewer draws its own arrow while the helper moves the mouse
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
            self.release_input()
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
                    self.release_input()
            elif "t" in e and self.session:
                if e["t"] == "ack":
                    self.inflight = max(0, self.inflight - 1)
                elif e["t"] == "refresh":
                    self.screen.reset()
                elif not self.a.view_only:
                    if e["t"] in ("mm", "md", "mu"):
                        self.helper_moved_at = time.monotonic()
                    try:
                        if self.injector is None:
                            self.injector = make_injector(self.screen.mon)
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
        # The person at this computer allows every session; there is no way to skip this
        ok = await asyncio.to_thread(ask_consent_blocking, who)
        await ws.send(json.dumps({"type": "auth_result", "session": sid, "ok": ok, "consent": ok,
                                  "reason": "" if ok else "denied"}))
        if ok:
            self.session = sid
            status(f"กำลังถูกควบคุมโดย {who}", live=True)
            mon = self.screen.mon
            await ws.send(json.dumps({"type": "screen_info", "w": mon["width"], "h": mon["height"],
                                      "view_only": self.a.view_only}))
            self.screen.reset()
            self.stop_stream()
            self.stream_task = asyncio.create_task(self.stream(ws))
            self.cursor_task = asyncio.create_task(self.cursor(ws))

    async def stream(self, ws) -> None:
        """Keep at most 3 frames on the way to the viewer (it acks each one drawn), so frames never pile
        up on a slow line (that pile-up is what makes remote control feel laggy)."""
        interval = 1.0 / self.a.fps
        self.inflight = 0
        try:
            while self.session:
                t0 = time.monotonic()
                waited = 0.0
                while self.inflight >= 3 and waited < 1.0:
                    await asyncio.sleep(0.005)
                    waited += 0.005
                if waited >= 1.0:  # viewer that never acks (old page): carry on slowly
                    self.inflight = 0
                frame = await asyncio.to_thread(self.screen.grab)
                if frame:
                    await ws.send(frame)
                    self.inflight += 1
                await asyncio.sleep(max(0.0, interval - (time.monotonic() - t0)))
        except ConnectionClosed:
            pass

    async def cursor(self, ws) -> None:
        """Pointer position (0..1 of the shared screen) ~30 times a second when it moves; the capture
        itself has no pointer in it."""
        last = None
        try:
            while self.session:
                p = cursor_pos()
                mon = self.screen.mon
                # The helper is moving the mouse: their page already shows the arrow, so keep the
                # line free for the picture.
                if time.monotonic() - self.helper_moved_at < 0.5:
                    p = None
                if p is not None:
                    x = (p[0] - mon["left"]) / max(1, mon["width"] - 1)
                    y = (p[1] - mon["top"]) / max(1, mon["height"] - 1)
                    cur = (round(x, 4), round(y, 4)) if 0 <= x <= 1 and 0 <= y <= 1 else None
                    if cur != last:
                        last = cur
                        msg = {"type": "cursor", "x": cur[0], "y": cur[1]} if cur else \
                            {"type": "cursor", "hidden": True}
                        await ws.send(json.dumps(msg))
                await asyncio.sleep(1 / 30)
        except ConnectionClosed:
            pass

    def stop_stream(self) -> None:
        for name in ("stream_task", "cursor_task"):
            task = getattr(self, name, None)
            if task:
                task.cancel()
                setattr(self, name, None)

    def release_input(self) -> None:
        """Let go of any key / button the helper was still holding when the session ended."""
        try:
            if self.injector:
                self.injector.release_all()
        except Exception as exc:
            print("[KDesk] release error:", exc)


def main() -> None:
    global UI
    ap = argparse.ArgumentParser(description="K Tec Remote (KDesk host)")
    ap.add_argument("--server", help=f"relay websocket URL (default {DEFAULT_SERVER})")
    ap.add_argument("--password", help="fixed password (default: random each start)")
    ap.add_argument("--view-only", action="store_true", help="viewer can see but not control")
    ap.add_argument("--console", action="store_true", help="no window: print ID and password in the console")
    ap.add_argument("--fps", type=float, default=20)
    ap.add_argument("--quality", type=int, default=65, help="JPEG quality 1-95")
    ap.add_argument("--max-width", type=int, default=1920)
    ap.add_argument("--monitor", type=int, default=1, help="1 = primary monitor, 0 = all monitors")
    a = ap.parse_args()
    a.server = normalize_server(a.server or os.environ.get("KDESK_SERVER") or DEFAULT_SERVER)
    if a.password is not None and len(a.password) < MIN_PASSWORD_LEN:
        sys.exit(f"--password ต้องยาวอย่างน้อย {MIN_PASSWORD_LEN} ตัวอักษร")
    make_dpi_aware()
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
