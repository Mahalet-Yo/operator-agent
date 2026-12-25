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
// MODEL_MODE=llm: Lightning reads replies. Only NVIDIA_API_KEY is taken from NVIDIA_ENV_FILE; any OpenRouter key is
// removed, so no other provider can be called (cost cap $0: free tier only). The key is never printed.
if (process.env.MODEL_MODE === 'llm' && !process.env.NVIDIA_API_KEY && process.env.NVIDIA_ENV_FILE) {
  try {
    const line = fs.readFileSync(process.env.NVIDIA_ENV_FILE, 'utf8').split(/\r?\n/).find((l) => /^\s*NVIDIA_API_KEY\s*=/.test(l));
    if (line) process.env.NVIDIA_API_KEY = line.replace(/^\s*NVIDIA_API_KEY\s*=\s*/, '').replace(/^["']|["']$/g, '').trim();
  } catch { /* no file: offline reading */ }
}
delete process.env.OPENROUTER_API_KEY;
console.log(`reply reading: ${process.env.MODEL_MODE === 'llm' && process.env.NVIDIA_API_KEY ? 'Lightning (NVIDIA free tier) merged with the offline rules' : 'offline rules only'}`);
const key = process.env.RELAY_KEY;
if (!key) { console.error('RELAY_KEY missing: put RELAY_KEY=... in .env.simhours'); process.exit(1); }
console.log(`operator front door: state and logs in ${DIR}`);
startRelay(key);
