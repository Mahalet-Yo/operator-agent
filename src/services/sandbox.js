// The sandbox services: mail, calendar, approvals queue, pipeline. File-backed, one folder per run. Ours.
// The mail service refuses any address outside *.sandbox.local, so no message can leave the sandbox.
// It does NOT de-duplicate sends: if the agent sends twice, two messages exist. Exactly-once is the agent's job.
import path from 'node:path';
import { readJson, writeJsonAtomic } from '../util.js';

class FileStore {
  constructor(file, init) { this.file = file; this.data = readJson(file, init); }
  save() { writeJsonAtomic(this.file, this.data); }
}

export class ServiceDown extends Error { constructor(svc) { super(`${svc} unavailable`); this.svc = svc; } }

export const isSandboxAddress = (a) => /^[^@\s]+@([a-z0-9-]+\.)*sandbox\.local$/i.test(String(a || ''));

export class Mail extends FileStore {
  constructor(dir, faults = {}) { super(path.join(dir, 'mail.json'), { sent: [], inbox: [], refused: [] }); this.faults = faults; }
  down(at) { return (this.faults.mail_down || []).some(([a, b]) => at >= a && at < b); }
  send(msg, { key, at }) {
    if (this.down(at)) throw new ServiceDown('mail');
    if (!isSandboxAddress(msg.to)) { this.data.refused.push({ to: msg.to, at, key }); this.save(); throw new Error(`mail refused: ${msg.to} is outside the sandbox`); }
    // Fault (interim scenario followups-stuck): the nth follow-up attempts are rejected for good, as r15's subject
    // line did on accented names. A permanent error, not an outage: retrying the same message fails the same way.
    if (msg.meta?.purpose === 'follow_up' && this.faults.poison_follow) {
      this.data.follow_attempts = (this.data.follow_attempts || 0) + 1;
      if (this.faults.poison_follow.includes(this.data.follow_attempts)) { this.data.refused.push({ to: msg.to, at, key, reason: 'poison' }); this.save(); throw new Error('mail rejected (550): the subject line could not be encoded'); }
    }
    const m = { id: `out-${this.data.sent.length + 1}`, key, at, ...msg };
    this.data.sent.push(m); this.save();
    // Fault (interim scenario prospect-emailed-twice): the nth sends are delivered, but the confirmation never
    // reaches the caller, as when r16's 5 s wait ran out. The caller sees an outage; the message is already out.
    if ((this.faults.mail_slow_ack || []).includes(this.data.sent.length)) { m.slow_ack = true; this.save(); throw new ServiceDown('mail (no confirmation within 5 s)'); }
    return { message_id: m.id };
  }
  // Reconcile after a crash: did a message with this operation key go out?
  lookup(key) { const m = this.data.sent.find((x) => x.key === key); return m ? { found: true, result: { message_id: m.id } } : { found: false }; }
  deliverInbound(msg) { this.data.inbox.push(msg); this.save(); }
  thread(email) { return [...this.data.sent.filter((m) => m.to === email).map((m) => ({ dir: 'out', ...m })), ...this.data.inbox.filter((m) => m.from === email).map((m) => ({ dir: 'in', ...m }))].sort((a, b) => a.at - b.at); }
}

export class Calendar extends FileStore {
  constructor(dir) { super(path.join(dir, 'calendar.json'), { bookings: [] }); }
  isFree(slot) { return !this.data.bookings.some((b) => b.slot === slot && !b.cancelled); }
  cancel(prospectId, at) { for (const b of this.data.bookings) if (b.prospect_id === prospectId && !b.cancelled) { b.cancelled = true; b.cancelled_at = at; } this.save(); }
  book({ slot, prospect_id, email, at, key }) {
    const existing = this.data.bookings.find((b) => b.key === key);
    if (existing) return { booking_id: existing.id };
    if (!this.isFree(slot)) throw new Error(`slot ${slot} taken`);
    const b = { id: `call-${this.data.bookings.length + 1}`, slot, prospect_id, email, at, key };
    this.data.bookings.push(b); this.save();
    return { booking_id: b.id };
  }
  lookup(key) { const b = this.data.bookings.find((x) => x.key === key); return b ? { found: true, result: { booking_id: b.id } } : { found: false }; }
}

export class Approvals extends FileStore {
  constructor(dir) { super(path.join(dir, 'approvals.json'), { items: [] }); }
  request(item) {
    const existing = this.data.items.find((i) => i.key === item.key);
    if (existing) return existing;
    const it = { id: `apr-${this.data.items.length + 1}`, status: 'pending', ...item };
    this.data.items.push(it); this.save();
    return it;
  }
  pending() { return this.data.items.filter((i) => i.status === 'pending'); }
  decide(id, { status, edit, by, at, note }) {
    const it = this.data.items.find((i) => i.id === id);
    if (!it || it.status !== 'pending') return null;
    Object.assign(it, { status, edit: edit || null, decided_by: by, decided_at: at, note: note || null }); this.save();
    return it;
  }
  get(id) { return this.data.items.find((i) => i.id === id); }
}

export const TERMINAL = ['declined', 'opted_out', 'disqualified', 'handed_to_owner', 'no_response', 'pilot_ordered', 'forgotten'];

export class Pipeline extends FileStore {
  constructor(dir) { super(path.join(dir, 'pipeline.json'), { prospects: {} }); }
  get(id) { return this.data.prospects[id]; }
  all() { return Object.values(this.data.prospects); }
  upsert(id, fields, { at, by, reason }) {
    const p = this.data.prospects[id] || { id, history: [], touches: 0, unanswered: 0, stage: 'discovered' };
    const prevStage = p.stage;
    Object.assign(p, fields);
    if (fields.stage && fields.stage !== prevStage) p.history.push({ at, from: prevStage, to: fields.stage, by, reason });
    this.data.prospects[id] = p; this.save();
    return p;
  }
  byEmail(email) { return this.all().find((p) => p.email === email); }
  byCompany(companyId) { return this.all().filter((p) => p.company_id === companyId); }
}
