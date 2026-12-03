// Builds public/tools/kdesk/KTec-Remote-Setup.cmd: the one file people download for remote support.
// It embeds tools/kdesk/kdesk_host.py and kdesk_relay.py; the .cmd unpacks them to %LOCALAPPDATA%\KTecRemote,
// installs Python + packages if needed and asks whether this computer needs help or runs the relay.
// Run after editing either .py file:  node scripts/build-kdesk-setup.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'tools/kdesk');
const outDir = join(root, 'public/tools/kdesk');
const template = readFileSync(join(root, 'scripts/kdesk-setup-template.cmd'), 'utf8');
const files = ['kdesk_host.py', 'kdesk_relay.py'];

let out = template.replace(/\r?\n/g, '\n').trimEnd() + '\n\n';
for (const name of files) {
  const body = readFileSync(join(src, name), 'utf8').replace(/\r?\n/g, '\n');
  if (body.includes('::==END')) throw new Error(`${name} contains the end marker`);
  out += `::==FILE ${name}\n${body.endsWith('\n') ? body : body + '\n'}::==END\n`;
}
writeFileSync(join(outDir, 'KTec-Remote-Setup.cmd'), out.replace(/\n/g, '\r\n'));
console.log('wrote public/tools/kdesk/KTec-Remote-Setup.cmd');
