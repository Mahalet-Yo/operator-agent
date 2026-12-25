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

// A sync client (OneDrive) or a virus scanner can hold state.json for a moment: the rename then fails with EPERM, EBUSY
// or EACCES (practice run 2026-12-25: start_session failed this way). Retry for up to about a second, then write in place.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function save() {
  const tmp = `${FILE}.tmp`; const text = JSON.stringify(state, null, 1);
  fs.writeFileSync(tmp, text);
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, FILE); return; }
    catch (e) { if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; if (i >= 40) break; pause(25); }
  }
  fs.writeFileSync(FILE, text); try { fs.unlinkSync(tmp); } catch { /* left for the next save */ }
  log('errors.jsonl', { where: 'store.save', note: 'rename kept failing; wrote state.json in place' });
}

// Never write a token or secret to a log.
const scrub = (x) => JSON.parse(JSON.stringify(x ?? null, (k, v) => (/token|secret|relay_key|authorization/i.test(k) ? '[redacted]' : v)));
export function log(file, rec) {
  fs.appendFileSync(path.join(DIR, file), JSON.stringify({ wall: new Date().toISOString(), ...scrub(rec) }) + '\n');
}
