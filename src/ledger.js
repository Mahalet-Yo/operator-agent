// Exactly-once side effects. Ours.
// Events may be handled more than once (a crash before the checkpoint, a duplicate delivery).
// Every external effect (send a message, place an order, book a slot) goes through once():
//   1. done for this key?             -> return the stored result; nothing is repeated
//   2. intent but no done (a crash)?  -> ask the service whether the key already took effect (reconcile)
//   3. otherwise write the intent, do the effect, write done.
// The key is built from the action itself (who, what, which step), never from a timestamp or a random id.
import fs from 'node:fs';
import path from 'node:path';
import { appendJsonl, readJsonl } from './util.js';

export const ablated = (name) => (process.env.ABLATE || '').split(',').map((s) => s.trim()).includes(name);

export class Ledger {
  constructor(dir) {
    this.file = path.join(dir, 'effects.jsonl');
    fs.mkdirSync(dir, { recursive: true });
    this.intents = new Map(); this.done = new Map();
    for (const e of readJsonl(this.file)) (e.phase === 'intent' ? this.intents : this.done).set(e.key, e);
    this.seq = this.intents.size;
  }

  async once(key, kind, doFn, { reconcile, at } = {}) {
    if (ablated('ledger')) { const n = ++this.seq; crashPoint('before_effect', n); const result = await doFn(); crashPoint('after_effect', n); return { result, repeated: false, ablated: true }; }
    if (this.done.has(key)) return { result: this.done.get(key).result, repeated: true };
    if (this.intents.has(key) && !ablated('reconcile')) {
      const r = reconcile ? await reconcile(key) : { found: false };
      if (r.found) {
        const d = { key, kind, phase: 'done', result: r.result, reconciled: true, at };
        appendJsonl(this.file, d); this.done.set(key, d);
        return { result: r.result, repeated: true, reconciled: true };
      }
    }
    const n = this.intents.has(key) ? this.intents.get(key).n : ++this.seq;
    if (!this.intents.has(key)) { const i = { key, kind, phase: 'intent', n, at }; appendJsonl(this.file, i); this.intents.set(key, i); }
    crashPoint('before_effect', n);
    const result = await doFn();
    crashPoint('after_effect', n); // the effect happened, but done is not yet written: the hard case
    const d = { key, kind, phase: 'done', result, at };
    appendJsonl(this.file, d); this.done.set(key, d);
    return { result, repeated: false };
  }

  isDone(key) { return this.done.has(key); }
}

// Fault injection for restart tests: CRASH_AT="after_effect:7,before_effect:20" kills the process at that effect.
// Each point fires once per run (a marker file records it), so the restarted process goes past it.
export function crashPoint(kind, n) {
  const spec = process.env.CRASH_AT; const dir = process.env.RUN_DIR;
  if (!spec || !dir) return;
  for (const p of spec.split(',')) {
    const [k, v] = p.split(':');
    if (k === kind && Number(v) === n) {
      const marker = path.join(dir, 'state', `crashed-${k}-${v}`);
      if (fs.existsSync(marker)) return;
      fs.writeFileSync(marker, new Date().toISOString());
      process.stderr.write(`\n[fault] crash injected at ${kind} #${n}\n`);
      process.exit(42);
    }
  }
}
