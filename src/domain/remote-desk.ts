/**
 * Remote support (KDesk). The ERP runs on Vercel, which cannot keep long-lived WebSockets open,
 * so a small relay (tools/kdesk/kdesk_relay.py) runs on an always-on machine or VPS.
 * The computer that needs help runs tools/kdesk/kdesk_host.py, gets a 9-digit ID and a
 * password, and must click "allow". The viewer is built into Settings > รีโมตช่วยเหลือ and talks
 * to the relay straight from the browser; the ERP server never sees the screen.
 * Both programs ship inside one download, public/tools/kdesk/KTec-Remote-Setup.cmd
 * (rebuild it with `node scripts/build-kdesk-setup.mjs` after editing them).
 */

/** The one file people download: it installs everything and asks "needs help" or "relay server". */
export const REMOTE_SETUP = {
  href: '/tools/kdesk/KTec-Remote-Setup.cmd',
  label: 'KTec-Remote-Setup.cmd',
} as const;

export const RELAY_URL_STORAGE_KEY = 'ktec.remote.relayUrl';

/** Digits only; returns null unless it is exactly 9 digits. */
export function normalizeRemoteId(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  return digits.length === 9 ? digits : null;
}

/** 123456789 -> "123 456 789" */
export function formatRemoteId(id: string): string {
  const d = id.replace(/\D/g, '');
  return d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : id;
}

/**
 * Accepts what people type ("192.168.1.10:8765", "https://relay.example.com", "wss://x/ws")
 * and returns the relay's WebSocket URL, or null when it cannot be one.
 */
export function relayWsUrl(input: string): string | null {
  let url = input.trim().replace(/\/+$/, '');
  if (!url) return null;
  if (url.startsWith('https://')) url = 'wss://' + url.slice(8);
  else if (url.startsWith('http://')) url = 'ws://' + url.slice(7);
  else if (!/^wss?:\/\//.test(url)) url = 'ws://' + url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.hostname) return null;
  if (parsed.pathname === '' || parsed.pathname === '/') parsed.pathname = '/ws';
  return parsed.toString();
}

/** A page served over https may not open a plain ws:// socket (browsers block mixed content). */
export function isMixedContent(pageProtocol: string, wsUrl: string): boolean {
  if (pageProtocol !== 'https:' || !wsUrl.startsWith('ws://')) return false;
  const host = new URL(wsUrl).hostname;
  // Browsers treat loopback as secure, so ws://localhost works from an https page.
  return !(host === 'localhost' || host === '127.0.0.1' || host === '[::1]');
}

/** Pointer position inside the shown screen as 0..1 on each axis, clamped. */
export function toNormalized(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return {
    x: rect.width > 0 ? clamp((clientX - rect.left) / rect.width) : 0,
    y: rect.height > 0 ? clamp((clientY - rect.top) / rect.height) : 0,
  };
}

const FAIL_REASONS: Record<string, string> = {
  not_found: 'ไม่พบเครื่องที่มี ID นี้ (ปลายทางอาจยังไม่ได้เปิดโปรแกรม)',
  bad_password: 'รหัสผ่านไม่ถูกต้อง',
  denied: 'ปลายทางปฏิเสธการเชื่อมต่อ',
  busy: 'ปลายทางกำลังถูกเชื่อมต่อจากคนอื่นอยู่',
  locked: 'ใส่รหัสผิดหลายครั้ง ระบบล็อกไว้ 1 นาที',
  timeout: 'ปลายทางไม่ได้กดตอบรับภายในเวลาที่กำหนด',
  host_offline: 'ปลายทางออฟไลน์แล้ว',
};

export function remoteFailMessage(reason: string | undefined): string {
  return (reason && FAIL_REASONS[reason]) || `เชื่อมต่อไม่สำเร็จ${reason ? `: ${reason}` : ''}`;
}

/** Messages the relay / host send to the viewer as text frames. */
export type RemoteServerMessage =
  | { type: 'waiting' }
  | { type: 'auth_ok' }
  | { type: 'auth_fail'; reason?: string }
  | { type: 'screen_info'; w: number; h: number; view_only?: boolean }
  | { type: 'peer_left'; reason?: string };

/** Input events the viewer sends to the host (coordinates normalised 0..1). */
export type RemoteInputEvent =
  | { t: 'mm'; x: number; y: number }
  | { t: 'md' | 'mu'; b: number; x: number; y: number }
  | { t: 'wh'; dy: number }
  | { t: 'kd' | 'ku'; k: string }
  | { t: 'refresh' };
