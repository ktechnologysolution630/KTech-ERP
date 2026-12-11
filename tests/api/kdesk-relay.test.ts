import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
// @ts-expect-error ws ships no types and @types/ws is not installed
import { WebSocket } from 'ws';
import { createKdeskRelay, KDESK_PATH } from '../../server/kdesk-relay.mjs';

type Msg = Record<string, unknown> & { type: string };

let server: Server;
let url: string;
let cookie: string;

beforeAll(async () => {
  const upgrade = createKdeskRelay();
  server = createServer();
  server.on('upgrade', (req, socket, head) => {
    if (!upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${KDESK_PATH}`;
  // NODE_ENV=test: the relay accepts the development secret
  const token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject('u1').sign(
    new TextEncoder().encode('dev-secret-change-in-production-ktec-erp-2026'),
  );
  cookie = `ktec_session=${token}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** A socket that queues every text message so a test can wait for the next one of a type. */
function open(headers: Record<string, string> = {}) {
  const ws = new WebSocket(url, { headers });
  const inbox: Msg[] = [];
  const waiters: ((m: Msg) => void)[] = [];
  ws.on('message', (data: Buffer, isBinary: boolean) => {
    if (isBinary) return;
    const m = JSON.parse(String(data)) as Msg;
    const w = waiters.shift();
    if (w) w(m);
    else inbox.push(m);
  });
  const next = () => new Promise<Msg>((r) => (inbox.length ? r(inbox.shift()!) : waiters.push(r)));
  const ready = new Promise<void>((r) => ws.once('open', () => r()));
  return { ws, next, ready, send: (m: object) => ws.send(JSON.stringify(m)) };
}

async function onlineHost() {
  const host = open();
  await host.ready;
  host.send({ type: 'host_hello' });
  const ok = await host.next();
  return { host, id: String(ok.id) };
}

async function askToView(id: string, password: string) {
  const viewer = open({ cookie });
  await viewer.ready;
  viewer.send({ type: 'viewer_hello', id, password, name: 'ทดสอบ' });
  return viewer;
}

describe('KDesk relay', () => {
  test('a viewer must be signed in to the ERP', async () => {
    const { host, id } = await onlineHost();
    const viewer = open();
    await viewer.ready;
    viewer.send({ type: 'viewer_hello', id, password: 'abcd1234' });
    expect(await viewer.next()).toMatchObject({ type: 'auth_fail', reason: 'not_signed_in' });
    host.ws.close();
  });

  test('a blank or short password is refused without asking the host', async () => {
    const { host, id } = await onlineHost();
    for (const pw of ['', '1234567']) {
      const viewer = await askToView(id, pw);
      expect(await viewer.next()).toMatchObject({ type: 'auth_fail', reason: 'bad_password' });
    }
    host.ws.close();
  });

  test('wrong passwords lock the host after five tries', async () => {
    const { host, id } = await onlineHost();
    for (let i = 0; i < 5; i++) {
      const viewer = await askToView(id, 'short');
      expect(await viewer.next()).toMatchObject({ reason: 'bad_password' });
    }
    const viewer = await askToView(id, 'abcd1234');
    expect(await viewer.next()).toMatchObject({ type: 'auth_fail', reason: 'locked' });
    host.ws.close();
  });

  test('a host that allows without its user pressing allow is refused', async () => {
    const { host, id } = await onlineHost();
    const viewer = await askToView(id, 'abcd1234');
    const req = await host.next();
    expect(req).toMatchObject({ type: 'auth_request', password: 'abcd1234' });
    host.send({ type: 'auth_result', session: req.session, ok: true }); // no consent flag: an old or altered host
    expect(await viewer.next()).toMatchObject({ type: 'waiting' });
    expect(await viewer.next()).toMatchObject({ type: 'auth_fail', reason: 'host_outdated' });
    expect(await host.next()).toMatchObject({ type: 'session_end', session: req.session });
    host.ws.close();
  });

  test('the session starts only when the user at the host allows it', async () => {
    const { host, id } = await onlineHost();
    const viewer = await askToView(id, 'abcd1234');
    const req = await host.next();
    host.send({ type: 'auth_result', session: req.session, ok: true, consent: true });
    expect(await viewer.next()).toMatchObject({ type: 'waiting' });
    expect(await viewer.next()).toMatchObject({ type: 'auth_ok' });
    host.ws.close();
  });

  test('the user at the host can say no', async () => {
    const { host, id } = await onlineHost();
    const viewer = await askToView(id, 'abcd1234');
    const req = await host.next();
    host.send({ type: 'auth_result', session: req.session, ok: false, consent: false, reason: 'denied' });
    expect(await viewer.next()).toMatchObject({ type: 'waiting' });
    expect(await viewer.next()).toMatchObject({ type: 'auth_fail', reason: 'denied' });
    host.ws.close();
  });
});
