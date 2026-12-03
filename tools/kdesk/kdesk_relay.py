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
