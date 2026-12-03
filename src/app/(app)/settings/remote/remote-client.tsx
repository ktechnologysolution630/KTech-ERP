'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Maximize2, MonitorSmartphone, PlugZap, ShieldCheck, X } from 'lucide-react';
import {
  REMOTE_SETUP,
  RELAY_URL_STORAGE_KEY,
  formatRemoteId,
  isMixedContent,
  normalizeRemoteId,
  relayWsUrl,
  remoteFailMessage,
  toNormalized,
  type RemoteInputEvent,
  type RemoteServerMessage,
} from '@/domain/remote-desk';

type Phase = 'idle' | 'connecting' | 'waiting' | 'live';

export function RemoteClient({ defaultRelay, viewerName }: { defaultRelay: string; viewerName: string }) {
  const [relay, setRelay] = useState(defaultRelay);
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

  // The relay address is per browser: remember the last one used.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(RELAY_URL_STORAGE_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from browser storage after mount
      if (saved) setRelay(saved);
    } catch {
      /* storage blocked: keep the default */
    }
  }, []);

  useEffect(() => () => wsRef.current?.close(), []);

  const send = useCallback((ev: RemoteInputEvent) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && !viewOnlyRef.current) ws.send(JSON.stringify(ev));
  }, []);

  const drawFrame = useCallback(async (data: Blob) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const bmp = await createImageBitmap(data.slice(1, data.size, 'image/jpeg')); // strip the 'F' prefix
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      canvas.getContext('2d')?.drawImage(bmp, 0, 0);
      bmp.close();
    } catch {
      /* a broken frame: wait for the next one */
    }
  }, []);

  function connect(e: React.FormEvent) {
    e.preventDefault();
    const id = normalizeRemoteId(remoteId);
    if (!id) return setStatus({ text: 'ID ต้องเป็นตัวเลข 9 หลัก', error: true });
    const url = relayWsUrl(relay);
    if (!url) return setStatus({ text: 'ที่อยู่ Relay server ไม่ถูกต้อง', error: true });
    if (isMixedContent(window.location.protocol, url)) {
      return setStatus({
        text: 'ระบบเปิดผ่าน https จึงต่อ relay แบบ ws:// ไม่ได้ ให้ตั้ง relay เป็น wss:// (มีใบรับรอง TLS)',
        error: true,
      });
    }
    try {
      localStorage.setItem(RELAY_URL_STORAGE_KEY, relay.trim());
    } catch {
      /* ignore */
    }

    wsRef.current?.close();
    endedByUser.current = false;
    setPhase('connecting');
    setStatus({ text: 'กำลังเชื่อมต่อ relay...' });
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      setPhase('idle');
      return setStatus({ text: 'ที่อยู่ Relay server ไม่ถูกต้อง', error: true });
    }
    ws.binaryType = 'blob';
    wsRef.current = ws;
    let opened = false;
    let failed = false;

    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({ type: 'viewer_hello', id, password, name: viewerName }));
    };
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') {
        void drawFrame(m.data as Blob);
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
        case 'peer_left':
          failed = true;
          setStatus({ text: remoteFailMessage(msg.reason), error: true });
          break;
      }
    };
    ws.onerror = () => {
      if (!opened) {
        failed = true;
        setStatus({ text: 'ติดต่อ Relay server ไม่ได้ ตรวจที่อยู่และว่า relay เปิดอยู่', error: true });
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
      send({ t: 'wh', dy: e.deltaY });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [phase, send]);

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
                value={remoteId}
                onChange={(e) => setRemoteId(e.target.value)}
                onBlur={() => setRemoteId((v) => formatRemoteId(v))}
                inputMode="numeric"
                autoComplete="off"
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
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="off"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-base"
              />
            </div>
            <div>
              <label htmlFor="remote-relay" className="mb-1 block text-xs font-medium text-slate-700">
                Relay server
              </label>
              <input
                id="remote-relay"
                value={relay}
                onChange={(e) => setRelay(e.target.value)}
                autoComplete="off"
                placeholder="wss://relay.example.com หรือ 192.168.1.10:8765"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <p className="mt-1 text-[11px] text-slate-500">ระบบจำค่านี้ไว้ในเบราว์เซอร์นี้</p>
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
            <h2 className="text-sm font-semibold text-slate-900">ติดตั้งครั้งแรก</h2>
            <a
              href={REMOTE_SETUP.href}
              download
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4" /> ดาวน์โหลดตัวติดตั้ง ({REMOTE_SETUP.label})
            </a>
            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed">
              <li>ใช้ไฟล์เดียวนี้ทั้ง 2 ฝั่ง ดับเบิลคลิกแล้วโปรแกรมจะติดตั้ง Python และส่วนที่ต้องใช้ให้เอง</li>
              <li>
                เครื่องที่เปิดตลอด (หรือ VPS) เลือก <b>2</b> เพื่อเป็น Relay server ทำครั้งเดียว
              </li>
              <li>
                เครื่องที่ต้องการให้ช่วย เลือก <b>1</b> ใส่ที่อยู่ relay ครั้งแรกครั้งเดียว จะได้ ID และรหัสผ่าน
                ครั้งต่อไปกดไอคอน &quot;K Tec Remote Support&quot; บนหน้าจอ
              </li>
              <li>ให้ปลายทางบอก ID + รหัสผ่าน แล้วกรอกในฟอร์มด้านซ้าย</li>
            </ol>
            <div className="flex gap-2 rounded-lg bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-800">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                ระบบนี้เปิดผ่าน https จึงต้องใช้ relay แบบ <b>wss://</b> (มีใบรับรอง TLS) ยกเว้นทดสอบบนเครื่องตัวเอง
                (localhost) ส่วนภาพหน้าจอวิ่งตรงจาก relay มาที่เบราว์เซอร์ ไม่ผ่านเซิร์ฟเวอร์ของ ERP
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
          <canvas
            ref={canvasRef}
            tabIndex={0}
            width={1280}
            height={720}
            aria-label="หน้าจอเครื่องปลายทาง"
            className="max-h-[calc(100dvh-220px)] max-w-full outline-none"
            onMouseMove={onMouseMove}
            onMouseDown={(e) => {
              canvasRef.current?.focus();
              send({ t: 'md', b: e.button, ...pos(e) });
              e.preventDefault();
            }}
            onMouseUp={(e) => {
              send({ t: 'mu', b: e.button, ...pos(e) });
              e.preventDefault();
            }}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              send({ t: 'kd', k: e.key });
              e.preventDefault();
            }}
            onKeyUp={(e) => {
              send({ t: 'ku', k: e.key });
              e.preventDefault();
            }}
          />
        </div>
      </div>
    </div>
  );
}
