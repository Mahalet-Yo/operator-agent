// Small shared helpers: files, ids, hashing, token estimates. Ours.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Run folders live outside the repository (and outside OneDrive) unless RUNS_DIR says otherwise; scripts/export-run.mjs copies the submitted run in.
export const RUNS = process.env.RUNS_DIR || path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '/tmp', 'operator-agent-runs');

export const sha = (s, n = 12) => crypto.createHash('sha256').update(typeof s === 'string' ? s : JSON.stringify(s)).digest('hex').slice(0, n);

export function readJson(p, fallback = undefined) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { if (fallback !== undefined && e.code === 'ENOENT') return fallback; throw new Error(`readJson ${p}: ${e.message}`); }
}

// Write to a temp file, flush it, then rename: a crash leaves the old file or the new one, never half of one.
export function writeJsonAtomic(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  fs.writeSync(fd, JSON.stringify(value, null, 2));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  // Windows: a sync client or scanner can hold the target for a moment; retry the rename briefly.
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) { if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || i >= 40) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
}

// Append one JSON line and flush it before returning.
export function appendJsonl(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const fd = fs.openSync(p, 'a');
  fs.writeSync(fd, JSON.stringify(obj) + '\n');
  fs.fsyncSync(fd);
  fs.closeSync(fd);
}

export function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// Rough token estimate (4 characters per token). The same estimator is used for budgets and for measurements.
export const tokens = (x) => Math.ceil((typeof x === 'string' ? x : JSON.stringify(x ?? '')).length / 4);

export function seeded(seed) {
  // mulberry32: a small deterministic random generator, so a sales week replays exactly from its seed.
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const clone = (x) => JSON.parse(JSON.stringify(x));

// Virtual time: minutes since the start of the sales week. Day 0 is a Monday.
export const fmtTime = (m) => `d${String(Math.floor(m / 1440)).padStart(2, '0')} ${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const dayOf = (m) => Math.floor(m / 1440);
export const weekOf = (m) => Math.floor(m / (1440 * 7)) + 1;
