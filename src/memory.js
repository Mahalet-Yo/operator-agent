// Memory in three scopes, kept as an append-only file. Ours.
//   prospect: one person or company (subject = prospect id): what they said, asked for, contact preference
//   work:     the system's own work (subject = prospect id or 'system'): sent, open, promised
//   business: what the business learns while it runs: owner edits, template trust, suppression (subject = 'business' or 'suppression').
//             The offer, prices and rules are not copied here: they live only in the registry, versioned.
// Each entry records its source, its time, and the entry it replaced. Forgetting rewrites the file so the values are gone.
import fs from 'node:fs';
import path from 'node:path';
import { appendJsonl, readJsonl, sha, writeJsonAtomic } from './util.js';

function renameRetry(a, b) { for (let i = 0; ; i++) { try { fs.renameSync(a, b); return; } catch (e) { if (i >= 40) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); } } }

export const emailHash = (email) => sha(String(email).trim().toLowerCase(), 16);

export class Memory {
  constructor(dir) { this.dir = dir; this.file = path.join(dir, 'memory.jsonl'); fs.mkdirSync(dir, { recursive: true }); this._load(); }

  _load() {
    this.entries = readJsonl(this.file);
    this.seq = this.entries.length;
    this.current = new Map(); // `${scope}|${subject}|${key}` -> entry
    for (const e of this.entries) this._index(e);
  }

  _index(e) {
    const k = `${e.scope}|${e.subject}|${e.key}`;
    if (e.op === 'forget') { for (const kk of [...this.current.keys()]) if (kk.split('|')[1] === e.subject && kk.split('|')[0] !== 'business') this.current.delete(kk); return; }
    if (e.forgotten) return;
    this.current.set(k, e);
  }

  write({ scope, subject, key, value, source, at, by }) {
    if (!['prospect', 'work', 'business'].includes(scope)) throw new Error(`bad scope ${scope}`);
    if (!source?.kind) throw new Error('memory entry needs a source');
    const prev = this.current.get(`${scope}|${subject}|${key}`);
    if (prev && JSON.stringify(prev.value) === JSON.stringify(value)) return prev; // no-op rewrite
    const e = { id: `m${++this.seq}`, scope, subject, key, value, source, at, by, supersedes: prev?.id || null };
    appendJsonl(this.file, e);
    this.entries.push(e);
    this._index(e);
    return e;
  }

  get(scope, subject, key) { return this.current.get(`${scope}|${subject}|${key}`)?.value; }
  entry(scope, subject, key) { return this.current.get(`${scope}|${subject}|${key}`); }

  list(scope, subject, prefix = '') {
    const out = [];
    for (const [k, e] of this.current) { const [s, sub, key] = k.split('|'); if (s === scope && sub === subject && key.startsWith(prefix)) out.push(e); }
    return out;
  }

  // Forget a person: drop their prospect and work entries and redact the values in the file.
  // The suppression entry (a hash of the address, business scope) stays so they are never contacted again.
  forget(subject, { at, by, reason }) {
    const redacted = this.entries.map((e) => (e.subject === subject && e.scope !== 'business' && !e.op ? { ...e, value: '[forgotten]', forgotten: true, source: { kind: e.source.kind, ref: '[forgotten]' } } : e));
    const marker = { id: `m${++this.seq}`, op: 'forget', scope: 'prospect', subject, key: '*', at, by, reason, source: { kind: 'request', ref: reason } };
    redacted.push(marker);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, redacted.map((e) => JSON.stringify(e)).join('\n') + '\n');
    renameRetry(tmp, this.file);
    this._load();
    return marker;
  }

  suppressed(email) { return !!this.get('business', 'suppression', emailHash(email)); }
  suppress(email, { at, by, reason, ref }) { return this.write({ scope: 'business', subject: 'suppression', key: emailHash(email), value: { reason }, source: { kind: 'reply', ref }, at, by }); }

  openCommitments(subject) { return this.list('work', subject, 'commitment:').filter((e) => e.value?.status === 'open'); }

  snapshot(toDir) {
    fs.mkdirSync(toDir, { recursive: true });
    fs.copyFileSync(this.file, path.join(toDir, 'memory.jsonl'));
    const view = {};
    for (const e of this.current.values()) {
      view[e.scope] ??= {}; view[e.scope][e.subject] ??= {};
      view[e.scope][e.subject][e.key] = { value: e.value, source: e.source, at: e.at, by: e.by, id: e.id, replaced: e.supersedes };
    }
    writeJsonAtomic(path.join(toDir, 'current.json'), view);
  }
}
