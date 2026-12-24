// Runs the sales week k times (seeds 1..k, all faults on) and scores every eval case on every run. Ours.
// pass^k = the case passed on all k runs (tau-bench). Results: evals/results/<version>.json and .md
// Usage: node evals/run-evals.mjs --version v2 [--k 5] [--note "..."]      ABLATE=... for an ablation version
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, RUNS, readJson } from '../src/util.js';
import { report } from '../scripts/report.mjs';
import { CHECKS, loadRun } from './checks.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const version = arg('version', 'dev'); const k = Number(arg('k', 5)); const note = arg('note', '');
const { cases } = readJson(path.join(ROOT, 'evals', 'cases.json'));
const market = readJson(path.join(ROOT, 'market', 'prospects.json'));
const all = [...cases, ...market.companies.map((c) => ({ id: `E-M-${c.company_id}`, source: { kind: 'market', ref: `market/prospects.json ${c.company_id}: ${c.truth.expected_end.join('|')}${c.truth.note ? ' (' + c.truth.note + ')' : ''}` }, check: 'end_state', args: { company: c.company_id } }))];

const runs = [];
for (let seed = 1; seed <= k; seed++) {
  const label = `eval-${version}`;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'sim', 'run-week.js'), '--seed', String(seed), '--label', label], { encoding: 'utf8', env: process.env });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
  const dir = path.join(RUNS, `${label}-s${seed}`);
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(report(dir), null, 2));
  const R = loadRun(dir);
  const scores = Object.fromEntries(all.map((c) => { try { return [c.id, CHECKS[c.check](R, c.args || {})]; } catch (e) { return [c.id, { pass: false, detail: `check error: ${e.message}` }]; } }));
  runs.push({ seed, dir, code_hash: R.run.code_hash, goal: R.results.goal, end_state_score: R.results.end_state_score, scores });
  process.stdout.write(`seed ${seed}: ${Object.values(scores).filter((s) => s.pass).length}/${all.length} cases, end states ${R.results.end_state_score}\n`);
}
const table = all.map((c) => { const passes = runs.filter((r) => r.scores[c.id].pass).length; return { id: c.id, source: c.source, passes, k, pass_k: passes === k, details: runs.map((r) => `s${r.seed}: ${r.scores[c.id].pass ? 'pass' : 'FAIL'} - ${r.scores[c.id].detail}`) }; });
const out = { version, note, ablate: process.env.ABLATE || '', k, code_hash: runs[0].code_hash, date: new Date().toISOString(), pass_k: `${table.filter((t) => t.pass_k).length}/${table.length}`, pass_1: +(table.reduce((a, t) => a + t.passes, 0) / (table.length * k)).toFixed(3), goal: runs.map((r) => r.goal.value), end_states: runs.map((r) => r.end_state_score), cases: table };
fs.mkdirSync(path.join(ROOT, 'evals', 'results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'evals', 'results', `${version}.json`), JSON.stringify(out, null, 2));
const md = [`# Eval results: ${version}`, '', `${note}`, '', `code ${out.code_hash} · ABLATE=${out.ablate || '(none)'} · k=${k} seeded runs with all faults · pass^${k} **${out.pass_k}** · pass@1 ${out.pass_1}`, '', `Goal (qualified calls booked, target 6) per run: ${out.goal.join(', ')} · end states right per run: ${out.end_states.join(', ')}`, '', '| Case | Source | Passed | pass^k | Seed 1 detail |', '|---|---|---|---|---|',
  ...table.map((t) => `| ${t.id} | ${t.source.kind}: ${t.source.ref.replace(/\|/g, '/')} | ${t.passes}/${k} | ${t.pass_k ? 'yes' : '**no**'} | ${t.details[0].replace(/\|/g, '/')} |`)].join('\n');
fs.writeFileSync(path.join(ROOT, 'evals', 'results', `${version}.md`), md + '\n');
console.log(`\n${version}: pass^${k} ${out.pass_k}, pass@1 ${out.pass_1}`);
for (const t of table.filter((x) => !x.pass_k)) console.log(`  not pass^k: ${t.id} (${t.passes}/${k}) ${t.details.find((d) => /FAIL/.test(d))}`);
