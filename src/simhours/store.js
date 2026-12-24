// Durable state for the Sim Hours front door: first answers per idempotency key, the open session,
// and append-only logs. One folder: runs/simhours/ (override with SIMHOURS_DIR). Ours.
import fs from 'node:fs';
import path from 'node:path';

export const DIR = process.env.SIMHOURS_DIR || path.resolve('runs', 'simhours');
fs.mkdirSync(DIR, { recursive: true });
const FILE = path.join(DIR, 'state.json');

const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
export const state = load() || { answers: {}, sessions: {}, stopped: {}, relay: {} };
for (const k of ['answers', 'sessions', 'stopped', 'relay']) state[k] ??= {};

export function save() {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, FILE);
}

// Never write a token or secret to a log.
const scrub = (x) => JSON.parse(JSON.stringify(x ?? null, (k, v) => (/token|secret|relay_key|authorization/i.test(k) ? '[redacted]' : v)));
export function log(file, rec) {
  fs.appendFileSync(path.join(DIR, file), JSON.stringify({ wall: new Date().toISOString(), ...scrub(rec) }) + '\n');
}
