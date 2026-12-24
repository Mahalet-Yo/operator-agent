// Copies one run into the repository as the submitted sales week. Ours.
//   traces/sales-week.jsonl       every step
//   memory/week-N/                memory as it stood at the end of each simulated week
//   runs/submitted/               sandbox records, ledger, events, owner inbox, end-state registry, results.json
// Usage: node scripts/export-run.mjs <runDir>
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/util.js';
import { report } from './report.mjs';

const src = path.resolve(process.argv[2] || '');
if (!fs.existsSync(path.join(src, 'run.json'))) { console.error('usage: node scripts/export-run.mjs <runDir>'); process.exit(1); }
fs.writeFileSync(path.join(src, 'results.json'), JSON.stringify(report(src), null, 2));
const cp = (a, b) => { fs.mkdirSync(path.dirname(path.join(ROOT, b)), { recursive: true }); fs.cpSync(path.join(src, a), path.join(ROOT, b), { recursive: true }); };
for (const d of ['traces', 'memory', path.join('runs', 'submitted')]) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
cp('traces/trace.jsonl', 'traces/sales-week.jsonl');
for (const w of fs.readdirSync(path.join(src, 'memory')).filter((f) => f.startsWith('week-'))) cp(`memory/${w}`, `memory/${w}`);
cp('memory/memory.jsonl', 'memory/final/memory.jsonl');
for (const f of ['run.json', 'results.json', 'sandbox', 'state/events.jsonl', 'state/effects.jsonl', 'state/state.json', 'state/driver.json', 'owner', 'registry']) if (fs.existsSync(path.join(src, f))) cp(f, path.join('runs', 'submitted', f));
console.log(`exported ${src} -> traces/, memory/, runs/submitted/`);
