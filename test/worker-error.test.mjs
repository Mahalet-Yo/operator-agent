// An error inside one event: it is logged (trace, events log, owner inbox), the event is set aside, and the run finishes.
// Runs one short simulated week with FAULT_THROW_EVENT in a temporary folder (offline, about 10 s). Ours.
// Run: node test/worker-error.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-error-'));
const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
let n = 0; const ok = () => n++;
try {
  const env = { ...process.env, FAULT_THROW_EVENT: 'prospect.qualified', MODEL_MODE: 'offline' };
  delete env.INTERIM_FAULTS; delete env.ABLATE;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'sim', 'run-week.js'), '--seed', '1', '--out', tmp, '--label', 'worker-error-test'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, `the run finishes despite the error (exit ${r.status}): ${r.stderr.slice(0, 300)}`); ok();

  const events = rd(path.join(tmp, 'state', 'events.jsonl'));
  const errs = events.filter((e) => e.kind === 'error');
  assert.equal(errs.length, 1, 'one error in the events log'); assert.equal(errs[0].event_type, 'prospect.qualified'); ok();
  assert.ok(events.some((e) => e.kind === 'finished'), 'the run reached its end'); ok();

  const steps = rd(path.join(tmp, 'traces', 'trace.jsonl')).filter((t) => t.error && /dead event/.test(t.note || ''));
  assert.equal(steps.length, 1, 'one error trace step'); assert.ok(steps[0].at_code.length && steps[0].at_code.every((f) => /^[\w.-]+\.m?js:\d+$/.test(f)), 'code location as file:line, no paths'); ok();

  const told = rd(path.join(tmp, 'owner', 'inbox.jsonl')).filter((x) => x.kind === 'event_failed');
  assert.equal(told.length, 1, 'the owner is told once'); ok();

  const state = JSON.parse(fs.readFileSync(path.join(tmp, 'state', 'state.json'), 'utf8'));
  assert.equal(state.dead_events.length, 1, 'one dead event kept'); assert.equal(state.queue.some((q) => q.id === state.dead_events[0].event_id), false, 'not left in the queue'); ok();

  const all = fs.readFileSync(path.join(tmp, 'traces', 'trace.jsonl'), 'utf8') + fs.readFileSync(path.join(tmp, 'state', 'events.jsonl'), 'utf8');
  assert.equal(/[A-Za-z]:[\\/]{1,2}Users|\/home\//.test(all), false, 'no local paths in the logs'); ok();
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`worker-error: ${n} of ${n} passed`);
