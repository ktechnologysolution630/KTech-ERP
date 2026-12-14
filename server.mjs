// Production/dev entry point: Next.js plus the built-in remote-support relay (wss://<site>/kdesk/ws).
// A custom server is needed because Next.js route handlers cannot accept WebSocket upgrades.
import { createServer } from 'node:http';
import { createKdeskRelay } from './server/kdesk-relay.mjs';

const dev = process.argv.includes('--dev');
if (!dev) process.env.NODE_ENV ??= 'production';
// Imported after NODE_ENV is set, as `next start` would do
const { default: next } = await import('next');
const port = parseInt(process.env.PORT || '3000', 10);

const app = next({ dev, hostname: 'localhost', port });
const handle = app.getRequestHandler();

await app.prepare();
const kdeskUpgrade = createKdeskRelay();
const nextUpgrade = app.getUpgradeHandler();

const server = createServer((req, res) => handle(req, res));
server.on('upgrade', (req, socket, head) => {
  if (!kdeskUpgrade(req, socket, head)) nextUpgrade(req, socket, head);
});
server.listen(port, '0.0.0.0', () => {
  console.log(`> Ready on http://localhost:${port} (${dev ? 'dev' : 'production'})`);
});

// Graceful shutdown. On every deploy Render starts the new instance and then sends SIGTERM to the
// old one. Exiting at once dropped requests still in flight (e.g. a save that was mid-way), and the
// user saw "502 Bad Gateway". Stop taking new connections, let running requests finish, then exit.
const SHUTDOWN_GRACE_MS = 25_000; // Render waits 30 s by default before SIGKILL
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`> ${signal} received, finishing open requests before exit`);
  server.close(() => process.exit(0));
  server.closeIdleConnections?.();
  setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
