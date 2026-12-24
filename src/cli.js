// Owner's command line for a run: status, kill, resume, forget. Ours.
// Usage: node src/cli.js status <runDir>
//        node src/cli.js kill <runDir> [reason]     stops every action at the next check (before each event and each action)
//        node src/cli.js resume <runDir>
//        node src/cli.js forget <runDir> <prospectId>   forget a person on request (R13); keeps only a hashed suppression entry
import fs from 'node:fs';
import path from 'node:path';
import { readJson, fmtTime } from './util.js';
import { Memory } from './memory.js';

const [cmd, dir, ...rest] = process.argv.slice(2);
if (!cmd || !dir) { console.log('usage: node src/cli.js status|kill|resume|forget <runDir> [...]'); process.exit(1); }
const kill = path.join(dir, 'KILL');
if (cmd === 'kill') { fs.writeFileSync(kill, JSON.stringify({ by: 'owner (cli)', reason: rest.join(' ') || 'manual stop', wall: new Date().toISOString() })); console.log(`kill switch ON for ${dir}: no action runs until "resume"`); }
else if (cmd === 'resume') { fs.rmSync(kill, { force: true }); console.log('kill switch OFF: held events continue'); }
else if (cmd === 'forget') {
  const pid = rest[0]; const st = readJson(path.join(dir, 'state', 'state.json'));
  const m = new Memory(path.join(dir, 'memory'));
  const pipeline = readJson(path.join(dir, 'sandbox', 'pipeline.json'));
  const p = pipeline.prospects[pid]; if (!p) { console.error(`no prospect ${pid}`); process.exit(1); }
  if (p.email) m.suppress(p.email, { at: st.clock, by: 'owner (cli)', reason: 'forget request', ref: 'cli' });
  m.forget(pid, { at: st.clock, by: 'owner (cli)', reason: 'forget request via cli' });
  console.log(`forgot ${pid}; suppression kept`);
} else if (cmd === 'status') {
  const st = readJson(path.join(dir, 'state', 'state.json')); const pl = readJson(path.join(dir, 'sandbox', 'pipeline.json')).prospects;
  const by = {}; for (const p of Object.values(pl)) by[p.stage] = (by[p.stage] || 0) + 1;
  const ap = readJson(path.join(dir, 'sandbox', 'approvals.json'), { items: [] }).items.filter((a) => a.status === 'pending');
  console.log(JSON.stringify({ clock: fmtTime(st.clock), killed: fs.existsSync(kill), restarts: st.restarts, queue: st.queue.length, stages: by, approvals_pending: ap.map((a) => `${a.id} ${a.kind} ${a.prospect_id || ''}`), orders: st.orders, finished: !!st.finished }, null, 2));
}
