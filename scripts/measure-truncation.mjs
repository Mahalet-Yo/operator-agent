// Counts, per agent and source, how many steps had the source cut to budget in a trace.
// Usage: node scripts/measure-truncation.mjs <trace.jsonl> [out.json]
import fs from 'node:fs';
const [trace, out] = process.argv.slice(2);
const L = fs.readFileSync(trace, 'utf8').trim().split('\n').map((x) => JSON.parse(x));
const t = {};
for (const l of L) { if (!l.context) continue; for (const s of l.context.sources) { const k = `${l.agent}/${s.source}`; t[k] ??= { cut: 0, steps: 0 }; t[k].steps++; if (s.truncated) t[k].cut++; } }
const res = { trace: trace.replace(/\\/g, '/').split('/').slice(-3).join('/'), sources_cut: Object.fromEntries(Object.entries(t).filter(([, v]) => v.cut)) };
if (out) fs.writeFileSync(out, JSON.stringify(res, null, 2) + '\n');
console.log(JSON.stringify(res, null, 2));
