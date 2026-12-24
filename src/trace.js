// One line per step: trigger, agent, what entered its context, model and cost, actions with their policy tiers, and why. Ours.
import path from 'node:path';
import { appendJsonl, fmtTime } from './util.js';

export class Tracer {
  constructor(dir) { this.file = path.join(dir, 'trace.jsonl'); this.n = 0; }
  step(rec) {
    const line = { step: `${rec.run_id || ''}:${Date.now().toString(36)}:${++this.n}`, at: rec.at, at_label: fmtTime(rec.at), wall: new Date().toISOString(), ...rec };
    appendJsonl(this.file, line);
    return line;
  }
}
