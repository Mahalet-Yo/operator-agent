// Start the operator agent's Sim Hours front door over the relay.
// The relay key is read from .env.simhours (gitignored) as RELAY_KEY=..., or from the environment. It is never printed.
import fs from 'node:fs';
import { startRelay } from './relay.js';
import { DIR } from './store.js';

function readEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no file */ }
}
readEnv('.env.simhours');
const key = process.env.RELAY_KEY;
if (!key) { console.error('RELAY_KEY missing: put RELAY_KEY=... in .env.simhours'); process.exit(1); }
console.log(`operator front door: state and logs in ${DIR}`);
startRelay(key);
