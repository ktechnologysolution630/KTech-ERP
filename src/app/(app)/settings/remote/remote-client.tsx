'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Maximize2, MonitorSmartphone, PlugZap, ShieldCheck, X } from 'lucide-react';
import {
  REMOTE_APP,
  builtInRelayUrl,
  formatRemoteId,
  isMixedContent,
  normalizeRemoteId,
  parseRemoteFrame,
  relayWsUrl,
  remoteFailMessage,
  toNormalized,
  wheelPixels,
  type RemoteInputEvent,
  type RemoteServerMessage,
} from '@/domain/remote-desk';

type Phase = 'idle' | 'connecting' | 'waiting' | 'live';

/** relayOverride: KDESK_RELAY_URL when an outside relay is used; empty = the relay built into this site. */
export function RemoteClient({ relayOverride, viewerName }: { relayOverride: string; viewerName: string }) {
  const [remoteId, setRemoteId] = useState('');
  const [password, setPassword] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [screenInfo, setScreenInfo] = useState<{ w: number; h: number; viewOnly: boolean } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewOnlyRef = useRef(false);
  const pendingMove = useRef<RemoteInputEvent | null>(null);
  const endedByUser = useRef(false);
  const drawChain = useRef<Promise<void>>(Promise.resolve());
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const lastPos = useRef({ x: 0, y: 0 });
  // While the helper moves the mouse, the arrow follows their hand right away instead of waiting
  // for the remote computer to report back (that round trip is what made it feel slow and jumpy).
  const localPointerUntil = useRef(0);
  const buttonsDown = useRef(new Set<number>());

  useEffect(() => () => wsRef.current?.close(), []);

  const send = useCallback((ev: RemoteInputEvent) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && !viewOnlyRef.current) ws.send(JSON.stringify(ev));
  }, []);

  // Frames are drawn strictly in order (a patch only makes sense on top of the frame before it),
  // then acknowledged so the host sends the next one: frames never pile up on a slow line.
  const drawFrame = useCallback(async (data: ArrayBuffer, ws: WebSocket) => {
    const canvas = canvasRef.current;
    const frame = parseRemoteFrame(data);
    try {
      if (canvas && frame) {
        const decode = (jpeg: Uint8Array) =>
          createImageBitmap(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
        if (frame.kind === 'full') {
          const bmp = await decode(frame.jpeg);
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          canvas.getContext('2d')?.drawImage(bmp, 0, 0);
          bmp.close();
        } else {
          const bmps = await Promise.all(frame.patches.map((p) => decode(p.jpeg)));
          const ctx = canvas.getContext('2d');
          bmps.forEach((bmp, i) => {
            ctx?.drawImage(bmp, frame.patches[i].x, frame.patches[i].y);
            bmp.close();
          });
        }
      }
    } catch {
      /* a broken frame: ask for a whole one */
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'refresh' }));
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ack' }));
  }, []);

  const moveCursor = useCallback((x?: number, y?: number, hidden?: boolean) => {
    const el = cursorRef.current;
    if (!el) return;
    if (hidden || x === undefined || y === undefined) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.left = `${x * 100}%`;
    el.style.top = `${y * 100}%`;
  }, []);

  function connect(e: React.FormEvent) {
    e.preventDefault();
    const id = normalizeRemoteId(remoteId);
    if (!id) return setStatus({ text: 'ID ต้องเป็นตัวเลข 9 หลัก', error: true });
    const url = relayOverride
      ? relayWsUrl(relayOverride)
      : builtInRelayUrl(window.location.protocol, window.location.host);
    if (!url || isMixedContent(window.location.protocol, url)) {
      return setStatus({ text: 'ตั้งค่าเซิร์ฟเวอร์รีโมตไม่ถูกต้อง แจ้งผู้ดูแลระบบ', error: true });
    }

    wsRef.current?.close();
    endedByUser.current = false;
    setPhase('connecting');
    setStatus({ text: 'กำลังเชื่อมต่อ...' });
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      setPhase('idle');
      return setStatus({ text: 'เชื่อมต่อเซิร์ฟเวอร์รีโมตไม่ได้', error: true });
    }
    ws.binaryType = 'arraybuffer';
    drawChain.current = Promise.resolve();
    wsRef.current = ws;
    let opened = false;
    let failed = false;

    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({ type: 'viewer_hello', id, password, name: viewerName }));
    };
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') {
        const data = m.data as ArrayBuffer;
        drawChain.current = drawChain.current.then(() => drawFrame(data, ws));
        return;
      }
      const msg = JSON.parse(m.data) as RemoteServerMessage;
      switch (msg.type) {
        case 'waiting':
          setPhase('waiting');
          setStatus({ text: 'รอปลายทางกด "อนุญาต" ...' });
          break;
        case 'auth_ok':
          setPhase('live');
          setStatus(null);
          setPassword('');
          requestAnimationFrame(() => canvasRef.current?.focus());
          break;
        case 'auth_fail':
          failed = true;
          setStatus({ text: remoteFailMessage(msg.reason), error: true });
          break;
        case 'screen_info':
          viewOnlyRef.current = !!msg.view_only;
          setScreenInfo({ w: msg.w, h: msg.h, viewOnly: !!msg.view_only });
          break;
        case 'cursor':
          if (Date.now() >= localPointerUntil.current) moveCursor(msg.x, msg.y, msg.hidden);
          break;
        case 'peer_left':
          failed = true;
          setStatus({ text: remoteFailMessage(msg.reason), error: true });
          break;
      }
    };
    ws.onerror = () => {
      if (!opened) {
        failed = true;
        setStatus({ text: 'เชื่อมต่อเซิร์ฟเวอร์รีโมตไม่ได้ ลองใหม่อีกครั้ง', error: true });
      }
    };
    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      viewOnlyRef.current = false;
      setPhase('idle');
      setScreenInfo(null);
      if (endedByUser.current) setStatus({ text: 'ตัดการเชื่อมต่อแล้ว' });
      else if (!failed) setStatus({ text: 'การเชื่อมต่อสิ้นสุดแล้ว' });
    };
  }

  function hangUp() {
    endedByUser.current = true;
    send({ t: 'release_all' });
    wsRef.current?.close();
  }

  function fullscreen() {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen();
    canvasRef.current?.focus();
  }

  // ---- input handlers on the canvas
  const pos = (e: { clientX: number; clientY: number }) =>
    toNormalized(e.clientX, e.clientY, canvasRef.current!.getBoundingClientRect());

  function onMouseMove(e: React.MouseEvent) {
    lastPos.current = pos(e);
    if (!viewOnlyRef.current) {
      localPointerUntil.current = Date.now() + 700;
      moveCursor(lastPos.current.x, lastPos.current.y);
    }
    if (!pendingMove.current) {
      requestAnimationFrame(() => {
        if (pendingMove.current) send(pendingMove.current);
        pendingMove.current = null;
      });
    }
    pendingMove.current = { t: 'mm', ...pos(e) };
  }

  // React's onWheel is passive, so attach a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || phase !== 'live') return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      send({ t: 'wh', dy: wheelPixels(e.deltaY, e.deltaMode), dx: wheelPixels(e.deltaX, e.deltaMode) });
    };
    // A drag that ends outside the picture still lets go of the button on the remote computer.
    const onWindowMouseUp = (e: MouseEvent) => {
      if (e.target === canvas || !buttonsDown.current.has(e.button)) return;
      buttonsDown.current.delete(e.button);
      send({ t: 'mu', b: e.button, ...lastPos.current });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [phase, send]);

  function onKey(e: React.KeyboardEvent, t: 'kd' | 'ku') {
    if (e.nativeEvent.isComposing) return;
    send({ t, k: e.key, c: e.code });
    e.preventDefault();
  }

  const live = phase === 'live';
  const busy = phase === 'connecting' || phase === 'waiting';

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
          <MonitorSmartphone className="h-5 w-5 text-blue-600" /> รีโมตช่วยเหลือ
        </h1>
        <p className="mt-1 text-xs text-slate-600">
          เข้าไปดูและควบคุมหน้าจอเครื่องของพนักงานเพื่อช่วยแก้ปัญหา ปลายทางต้องเปิดโปรแกรมและกด &quot;อนุญาต&quot; ทุกครั้ง
        </p>
      </div>

      {!live && (
        <div className="grid gap-5 lg:grid-cols-2">
          <form onSubmit={connect} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-sm font-semibold text-slate-900">เชื่อมต่อไปยังเครื่องปลายทาง</h2>
            <div>
              <label htmlFor="remote-id" className="mb-1 block text-xs font-medium text-slate-700">
                ID ของเครื่องปลายทาง (9 หลัก)
              </label>
              <input
                id="remote-id"
                name="kdesk-remote-id"
                value={remoteId}
                onChange={(e) => setRemoteId(e.target.value.replace(/[^\d\s-]/g, '').slice(0, 11))}
                onBlur={() => setRemoteId((v) => formatRemoteId(v))}
                inputMode="numeric"
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                placeholder="123 456 789"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base tracking-wider"
              />
            </div>
            <div>
              <label htmlFor="remote-pw" className="mb-1 block text-xs font-medium text-slate-700">
                รหัสผ่านที่แสดงบนเครื่องปลายทาง
              </label>
              <input
                id="remote-pw"
                name="kdesk-remote-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                data-1p-ignore
                data-lpignore="true"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <PlugZap className="h-4 w-4" />
              {phase === 'waiting' ? 'รอปลายทางอนุญาต...' : phase === 'connecting' ? 'กำลังเชื่อมต่อ...' : 'เชื่อมต่อ'}
            </button>
            {busy && (
              <button type="button" onClick={hangUp} className="w-full text-xs text-slate-500 hover:text-slate-700">
                ยกเลิก
              </button>
            )}
            <p role="status" className={`min-h-[1.25rem] text-sm ${status?.error ? 'text-red-600' : 'text-slate-600'}`}>
              {status?.text}
            </p>
          </form>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
            <h2 className="text-sm font-semibold text-slate-900">ฝั่งเครื่องที่ต้องการให้ช่วย</h2>
            <a
              href={REMOTE_APP.href}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4" /> ดาวน์โหลดโปรแกรม ({REMOTE_APP.label})
            </a>
            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed">
              <li>ส่งไฟล์นี้ให้เครื่องที่ต้องการให้ช่วย ดับเบิลคลิกเปิดได้เลย ไม่ต้องติดตั้ง</li>
              <li>หน้าต่างโปรแกรมจะแสดง ID 9 หลัก และรหัสผ่าน กดปุ่ม &quot;คัดลอก&quot; ข้างแต่ละช่องแล้ววางส่งในแชตได้</li>
              <li>ให้ปลายทางบอก ID + รหัสผ่าน แล้วกรอกในฟอร์มด้านซ้าย จากนั้นปลายทางกด &quot;อนุญาต&quot;</li>
            </ol>
            <div className="flex gap-2 rounded-lg bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-800">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                ครั้งแรกที่เปิด Windows อาจขึ้น &quot;Windows protected your PC&quot; ให้กด <b>More info</b> แล้ว{' '}
                <b>Run anyway</b> ปิดหน้าต่างโปรแกรมเมื่อไรก็ตัดการเชื่อมต่อทันที
              </span>
            </div>
          </div>
        </div>
      )}

      <div ref={stageRef} className={live ? 'flex flex-col overflow-hidden rounded-xl border border-slate-300 bg-black' : 'hidden'}>
        <div className="flex items-center gap-3 bg-slate-900 px-3 py-2 text-xs text-slate-200">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          <span className="flex-1 truncate">
            เชื่อมต่อกับ {formatRemoteId(remoteId)}
            {screenInfo && ` · ${screenInfo.w}×${screenInfo.h}`}
            {screenInfo?.viewOnly && ' · ดูอย่างเดียว'}
          </span>
          <button type="button" onClick={fullscreen} className="inline-flex items-center gap-1 rounded-md border border-slate-600 px-2.5 py-1 hover:bg-slate-800">
            <Maximize2 className="h-3.5 w-3.5" /> เต็มจอ
          </button>
          <button type="button" onClick={hangUp} className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700">
            <X className="h-3.5 w-3.5" /> ตัดการเชื่อมต่อ
          </button>
        </div>
        <div className="flex flex-1 items-center justify-center" style={{ minHeight: 'calc(100dvh - 220px)' }}>
          <div className="relative max-w-full">
            <canvas
              ref={canvasRef}
              tabIndex={0}
              width={1280}
              height={720}
              aria-label="หน้าจอเครื่องปลายทาง"
              className={`block max-h-[calc(100dvh-220px)] max-w-full outline-none ${screenInfo?.viewOnly ? 'cursor-default' : 'cursor-none'}`}
              onMouseMove={onMouseMove}
              onMouseLeave={() => (localPointerUntil.current = 0)}
              onMouseDown={(e) => {
                canvasRef.current?.focus();
                buttonsDown.current.add(e.button);
                pendingMove.current = null; // the press carries its own position
                send({ t: 'md', b: e.button, ...pos(e) });
                e.preventDefault();
              }}
              onMouseUp={(e) => {
                buttonsDown.current.delete(e.button);
                pendingMove.current = null;
                send({ t: 'mu', b: e.button, ...pos(e) });
                e.preventDefault();
              }}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => onKey(e, 'kd')}
              onKeyUp={(e) => onKey(e, 'ku')}
              onBlur={() => {
                buttonsDown.current.clear();
                send({ t: 'release_all' });
              }}
            />
            {/* The remote computer's mouse pointer (the screen capture itself has none) */}
            <div ref={cursorRef} aria-hidden className="pointer-events-none absolute hidden" style={{ left: 0, top: 0 }}>
              <svg width="18" height="24" viewBox="0 0 18 24" className="drop-shadow">
                <path d="M1 1 L1 19 L5.5 14.8 L8.6 22 L11.6 20.7 L8.6 13.6 L14.6 13.6 Z" fill="#fff" stroke="#000" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
