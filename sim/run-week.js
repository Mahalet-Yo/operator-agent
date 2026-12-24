// Runs one simulated four-week sales cycle (compressed), restarting the worker after every injected crash. Ours.
// Usage: node sim/run-week.js [--seed 1] [--out runs/<id>] [--no-faults] [--label name]
//   ABLATE=ledger,reconcile,...  switches a guard off, to measure what it prevents (see FAILURES.md)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, RUNS, writeJsonAtomic, sha } from '../src/util.js';
import { copyRegistry } from '../src/registry.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const seed = Number(arg('seed', 1));
const label = arg('label', (process.env.ABLATE ? `ablate-${process.env.ABLATE.replace(/,/g, '+')}` : 'main') + (process.env.INTERIM_FAULTS ? '-interim' : ''));
const runId = `${label}-s${seed}`;
const dir = path.resolve(arg('out', path.join(RUNS, runId)));
const noFaults = process.argv.includes('--no-faults');
const d = (day, h, m = 0) => day * 1440 + h * 60 + m;

// The faults of the week: a mail outage, a delivery-service outage, replies delivered twice, and three crashes.
const faults = noFaults ? {} : {
  mail_down: [[d(8, 10), d(8, 13)]],
  factory_down: [[d(15, 8), d(17, 12)]],
  duplicate_replies: [3, 9, 17, 26],
  duplicate_call_outcomes: true,
};
// The interim scenarios' faults (FAILURES.md), opt-in so v1-v7 results stay comparable: INTERIM_FAULTS=1.
if (!noFaults && process.env.INTERIM_FAULTS) Object.assign(faults, {
  factory_slow_ack: [1],            // pilot-ordered-twice: the first order is accepted but confirmed late
  mail_slow_ack: [6, 7, 8, 9, 30],  // prospect-emailed-twice: these sends go out but are confirmed late
  poison_follow: [5, 6],            // followups-stuck: the 5th and 6th follow-ups (after template trust) are rejected for good
  discount_withdrawn: 'd04 10:40',  // stale-discount-quoted: the owner withdraws D1; a prospect asks for it a day later
});
const crashAt = noFaults ? '' : 'after_effect:12,before_effect:31,after_effect:57';

fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
copyRegistry(path.join(dir, 'registry'));
writeJsonAtomic(path.join(dir, 'run.json'), { run_id: runId, seed, label, faults, crash_at: crashAt, ablate: process.env.ABLATE || '', model_mode: process.env.MODEL_MODE || 'offline', started: new Date().toISOString(), commit: git(), code_hash: codeHash() });

let restarts = 0; const t0 = Date.now();
for (;;) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'worker.js'), dir], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, RUN_DIR: dir, CRASH_AT: crashAt } });
  if (r.status === 0) break;
  if (r.status === 42 && restarts < 10) { restarts++; continue; }
  console.error(`worker exited with ${r.status}`); process.exit(1);
}
const ms = Date.now() - t0;
fs.writeFileSync(path.join(dir, 'state', 'driver.json'), JSON.stringify({ restarts, wall_ms: ms }, null, 2));
console.log(`run ${runId}: done in ${(ms / 1000).toFixed(1)} s with ${restarts} restart(s) -> ${dir}`);

function codeHash() {
  const files = []; const walk = (d) => { for (const f of fs.readdirSync(d).sort()) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.(js|mjs|json)$/.test(f)) files.push(p); } };
  for (const d of ['src', 'registry', 'market']) walk(path.join(ROOT, d));
  return sha(files.map((f) => path.relative(ROOT, f) + ':' + fs.readFileSync(f, 'utf8')).join('\n'), 10);
}
function git() { const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; }
