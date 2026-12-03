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
