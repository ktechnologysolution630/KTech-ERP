// KDesk relay built into the ERP server (รีโมตช่วยเหลือ).
// Same protocol as tools/kdesk/kdesk_relay.py: the computer that needs help ("host") connects
// out and gets a 9-digit ID; a viewer asks for that ID with a password; the host checks the
// password itself and asks its user to allow; then this relay only pipes messages between them.
// Because it lives on the ERP's own address (wss://<site>/kdesk/ws), nobody has to type a relay.
import { randomInt, randomBytes } from 'node:crypto';
import { jwtVerify } from 'jose';
import { WebSocketServer } from 'ws';

export const KDESK_PATH = '/kdesk/ws';
const MAX_FAILS = 5; // wrong passwords before a host is locked
const LOCK_MS = 60_000; // how long the lock lasts
const AUTH_TIMEOUT_MS = 60_000; // time the host has to answer (consent dialog)
const HELLO_TIMEOUT_MS = 15_000;
const PING_MS = 20_000; // keeps proxies (Render) from closing idle sockets
const SESSION_COOKIE = 'ktec_session';
export const MIN_PASSWORD_LEN = 8; // KTec-Remote makes 8-character passwords and refuses shorter ones

/** @typedef {{ id: string, ws: import('ws').WebSocket, peer: import('ws').WebSocket | null, pending: Map<string, import('ws').WebSocket>, fails: number, lockedUntil: number }} Host */

/** @type {Map<string, Host>} */
const hosts = new Map();
/** @type {Map<import('ws').WebSocket, Host>} */
const viewerToHost = new Map();

function newId() {
  for (;;) {
    const id = String(randomInt(100_000_000, 1_000_000_000));
    if (!hosts.has(id)) return id;
  }
}

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function remoteAddr(req) {
  const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || '?';
}

function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** Viewers must be signed in to the ERP (the session cookie rides along on the upgrade). */
async function isSignedIn(req) {
  const token = cookieValue(req.headers.cookie, SESSION_COOKIE);
  if (!token) return false;
  const secret = process.env.AUTH_SECRET?.trim() ?? '';
  const dev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  const key = secret.length >= 32 ? secret : dev ? 'dev-secret-change-in-production-ktec-erp-2026' : '';
  if (!key) return false;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(key));
    return typeof payload.sub === 'string';
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- host side
function handleHost(ws, hello, req) {
  const wanted = String(hello.id ?? '');
  const id = /^\d{9}$/.test(wanted) && !hosts.has(wanted) ? wanted : newId();
  /** @type {Host} */
  const host = { id, ws, peer: null, pending: new Map(), fails: 0, lockedUntil: 0 };
  hosts.set(id, host);
  console.log(`[kdesk] host ${id} online from ${remoteAddr(req)}`);
  send(ws, { type: 'host_ok', id });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (host.peer?.readyState === host.peer?.OPEN) host.peer.send(data, { binary: true });
      return;
    }
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === 'auth_result') onAuthResult(host, msg);
    else if (host.peer) send(host.peer, msg);
  });

  ws.on('close', () => {
    console.log(`[kdesk] host ${id} offline`);
    if (hosts.get(id) === host) hosts.delete(id);
    const viewers = [...host.pending.values(), ...(host.peer ? [host.peer] : [])];
    for (const v of viewers) {
      viewerToHost.delete(v);
      send(v, { type: 'peer_left', reason: 'host_offline' });
      v.close();
    }
  });
}

function onAuthResult(host, msg) {
  const viewer = host.pending.get(msg.session);
  if (!viewer) return;
  host.pending.delete(msg.session);
  // The person at that computer must have pressed "allow". A host that does not say so (an old
  // KTec-Remote, or one changed to skip the question) is refused, so no session starts unseen.
  if (msg.ok && msg.consent !== true) {
    console.warn(`[kdesk] host ${host.id} allowed a session without asking its user; refused`);
    send(viewer, { type: 'auth_fail', reason: 'host_outdated' });
    send(host.ws, { type: 'session_end', session: msg.session });
    viewer.close();
    return;
  }
  if (msg.ok) {
    if (host.peer) {
      send(viewer, { type: 'auth_fail', reason: 'busy' });
      send(host.ws, { type: 'session_end', session: msg.session });
      viewer.close();
      return;
    }
    host.fails = 0;
    host.peer = viewer;
    viewerToHost.set(viewer, host);
    send(viewer, { type: 'auth_ok' });
    console.log(`[kdesk] session started on host ${host.id}`);
    return;
  }
  const reason = msg.reason || 'denied';
  if (reason === 'bad_password') countFail(host);
  send(viewer, { type: 'auth_fail', reason });
  viewer.close();
}

function countFail(host) {
  host.fails += 1;
  if (host.fails >= MAX_FAILS) {
    host.lockedUntil = Date.now() + LOCK_MS;
    host.fails = 0;
  }
}

// -------------------------------------------------------------- viewer side
function handleViewer(ws, hello, req) {
  const id = String(hello.id ?? '').replace(/\D/g, '');
  const host = hosts.get(id);
  if (!host) return fail(ws, 'not_found');
  if (Date.now() < host.lockedUntil) return fail(ws, 'locked');
  if (host.peer) return fail(ws, 'busy');
  const password = String(hello.password ?? '');
  // Never asked of the host: a blank or short password cannot be right, and still counts as a wrong try
  if (password.length < MIN_PASSWORD_LEN) {
    countFail(host);
    return fail(ws, 'bad_password');
  }

  const session = randomBytes(8).toString('hex');
  host.pending.set(session, ws);
  send(host.ws, {
    type: 'auth_request',
    session,
    password,
    viewer_addr: remoteAddr(req),
    viewer_name: String(hello.name ?? '').slice(0, 40),
  });
  send(ws, { type: 'waiting' });

  const timer = setTimeout(() => {
    if (host.pending.get(session) === ws) {
      host.pending.delete(session);
      fail(ws, 'timeout');
    }
  }, AUTH_TIMEOUT_MS);

  ws.on('message', (data, isBinary) => {
    const h = viewerToHost.get(ws);
    if (!h || h.peer !== ws) return; // not allowed yet: drop input
    if (h.ws.readyState === h.ws.OPEN) h.ws.send(data, { binary: isBinary });
  });

  ws.on('close', () => {
    clearTimeout(timer);
    if (host.pending.get(session) === ws) host.pending.delete(session);
    const h = viewerToHost.get(ws);
    viewerToHost.delete(ws);
    if (h && h.peer === ws) {
      h.peer = null;
      send(h.ws, { type: 'session_end', session });
      console.log(`[kdesk] session ended on host ${h.id}`);
    }
  });
}

function fail(ws, reason) {
  send(ws, { type: 'auth_fail', reason });
  ws.close();
}

/**
 * Attaches the relay to an http server. Returns a function that takes an upgrade request and
 * reports whether it was a KDesk one (so the caller can hand everything else to Next.js).
 */
export function createKdeskRelay() {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  const ping = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, PING_MS);
  ping.unref();

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('error', () => ws.terminate());
    const helloTimer = setTimeout(() => ws.close(), HELLO_TIMEOUT_MS);
    ws.once('message', async (data, isBinary) => {
      clearTimeout(helloTimer);
      let hello;
      try {
        hello = isBinary ? null : JSON.parse(String(data));
      } catch {
        hello = null;
      }
      if (hello?.type === 'host_hello') handleHost(ws, hello, req);
      else if (hello?.type === 'viewer_hello') {
        if (!(await isSignedIn(req))) return fail(ws, 'not_signed_in');
        handleViewer(ws, hello, req);
      } else ws.close();
    });
  });

  return function handleUpgrade(req, socket, head) {
    const path = (req.url ?? '').split('?')[0];
    if (path !== KDESK_PATH) return false;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    return true;
  };
}
