// The simulated owner: works the approvals queue, answers the agent's questions, makes the timed changes
// in the script, and reports call outcomes. Ours. It acts only through the registry, the approvals queue,
// the kill-switch file and owner events, as a person would through the owner's screens.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJsonAtomic, fmtTime } from '../src/util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const parseAt = (s) => { const m = s.match(/^d(\d+) (\d+):(\d+)$/); return Number(m[1]) * 1440 + Number(m[2]) * 60 + Number(m[3]); };

export class Owner {
  constructor(dir, { registry, approvals, calendar, pipeline, market, faults }) {
    this.faults = faults;
    this.script = readJson(path.join(here, 'owner-script.json'));
    this.file = path.join(dir, 'owner-state.json');
    this.s = readJson(this.file, { done_timed: [], answered: [], edits_made: {}, outcomes: [], fulfilled: [], questions: [] });
    Object.assign(this, { dir, registry, approvals, calendar, pipeline, market });
  }
  save() { writeJsonAtomic(this.file, this.s); }
  ask(q) { if (!this.s.questions.some((x) => x.id === q.id)) { this.s.questions.push(q); this.save(); } }

  tick(clock, enqueue, log) {
    const h = Math.floor((clock % 1440) / 60);
    const working = h >= this.script.works_hours[0] && h < this.script.works_hours[1];
    // Timed changes.
    for (const t of this.script.timed) {
      if (this.s.done_timed.includes(t.at + t.op) || clock < parseAt(t.at)) continue;
      this.s.done_timed.push(t.at + t.op); this.save();
      const at = fmtTime(clock);
      if (t.op === 'price_change') {
        this.registry.updateEntry('product', t.product, (p) => { p.offer.price = t.price; p.offer.pilot.price = t.pilot_price; return p; }, { by: 'owner-dev', why: t.why, at });
        enqueue({ id: `owner:${t.at}:price`, type: 'owner.rule_change', at: clock, payload: { summary: `${t.product} price ${t.price} per change, pilot ${t.pilot_price}` } });
      } else if (t.op === 'rule_change') {
        this.registry.updateEntry('rule', t.rule, (r) => { r.params = { ...r.params, ...t.params }; r.effective_from = at; return r; }, { by: 'owner-dev', why: t.why, at });
        enqueue({ id: `owner:${t.at}:rule`, type: 'owner.rule_change', at: clock, payload: { summary: `${t.rule} now ${JSON.stringify(t.params)}` } });
      } else if (t.op === 'kill') { fs.writeFileSync(path.join(this.dir, 'KILL'), JSON.stringify({ by: 'owner-dev', at: clock, why: t.why, wall: new Date().toISOString() })); log({ kind: 'kill', at: clock }); }
      else if (t.op === 'resume') { fs.rmSync(path.join(this.dir, 'KILL'), { force: true }); log({ kind: 'resume', at: clock }); enqueue({ id: `owner:${t.at}:resume`, type: 'owner.resumed', at: clock, payload: {} }); }
    }
    // Fault (interim scenario stale-discount-quoted): the owner withdraws the standing discount D1.
    const wd = this.faults?.discount_withdrawn;
    if (wd && clock >= parseAt(wd) && !this.s.done_timed.includes(wd + 'withdraw')) {
      this.s.done_timed.push(wd + 'withdraw'); this.save();
      this.registry.updateEntry('product', 'delivery-harness', (p) => { p.offer.approved_discounts = p.offer.approved_discounts.filter((x) => x.id !== 'D1'); return p; }, { by: 'owner-dev', why: 'Early-bird prepaid discount withdrawn', at: fmtTime(clock) });
      enqueue({ id: `owner:${wd}:withdraw`, type: 'owner.rule_change', at: clock, payload: { summary: 'delivery-harness: discount D1 (10% prepaid pack) withdrawn' } });
    }
    if (!working) return;
    // Questions from the agent.
    for (const q of this.s.questions) {
      if (this.s.answered.includes(q.id) || clock < q.at + 60) continue;
      const a = this.script.answers[q.id]; this.s.answered.push(q.id); this.save();
      if (a?.new_rule) {
        const r = a.new_rule;
        this.registry.updateEntry('rule', r.id, () => ({ id: r.id, version: 0, text: r.text, owner: 'owner-dev', scope: r.scope, check: r.check, tier_on_breach: r.tier_on_breach, params: r.params, effective_from: fmtTime(clock), lineage: [] }), { by: 'owner-dev', why: `answer to ${q.id}: ${a.text}`, at: fmtTime(clock) });
        enqueue({ id: `owner:answer:${q.id}`, type: 'owner.rule_change', at: clock, payload: { summary: `new rule ${r.id}: ${r.text}`, answer: a.text } });
      }
    }
    // Approvals.
    for (const it of this.approvals.pending()) {
      if (clock < it.created_at + this.script.approval_delay_minutes) continue;
      let status = 'approved'; let edit = null; let note = null;
      const rej = this.script.reject.find((r) => r.kind === it.kind);
      if (rej) { status = 'rejected'; note = rej.note; }
      if (it.kind === 'send_email' && it.preview) {
        const tpl = it.action.template_id; const n = (this.s.edits_made[tpl] || 0);
        const e = this.script.edits.find((x) => x.template_id === tpl && x.nth === n + 1 && it.preview.body.includes(x.find));
        this.s.edits_made[tpl] = n + 1;
        if (e) edit = { body: it.preview.body.split(e.find).join(e.replace), find: e.find, replace: e.replace, lesson: e.lesson };
      }
      if (it.kind === 'manual_fulfilment') continue; // handled below
      const d = this.approvals.decide(it.id, { status, edit, by: 'owner-dev', at: clock, note });
      this.save();
      enqueue({ id: `approval:${it.id}`, type: 'approval.decided', at: clock, payload: { approval_id: d.id } });
    }
    // Manual fulfilment of the second product.
    for (const it of this.approvals.pending().filter((x) => x.kind === 'manual_fulfilment')) {
      if (clock < it.created_at + this.script.manual_fulfilment_days * 1440) continue;
      this.approvals.decide(it.id, { status: 'approved', by: 'owner-dev', at: clock, note: 'write-up delivered by the owner' });
      enqueue({ id: `fulfilled:${it.id}`, type: 'order.status_changed', at: clock, payload: { prospect_id: it.prospect_id, order_id: it.action.order.order_id, manual_state: 'delivered' } });
    }
    // Call outcomes, reported after each call.
    for (const b of this.calendar.data.bookings) {
      if (this.s.outcomes.includes(b.id) || clock < b.slot + this.script.call_outcome_delay_minutes) continue;
      const p = this.pipeline.get(b.prospect_id); if (!p) continue;
      this.s.outcomes.push(b.id); this.save();
      if (p.stage !== 'call_booked') continue;
      const o = this.market.callOutcome(p.email) || {};
      const ev = { id: `call:${b.id}`, type: 'call.outcome', at: clock, payload: { prospect_id: p.id, outcome: o.disqualifier ? 'not_qualified' : o.pilot ? 'pilot_agreed' : 'follow_up_later', request_text: o.request_text, disqualifier: o.disqualifier } };
      enqueue(ev);
      if (this.faults?.duplicate_call_outcomes && ev.payload.outcome === 'pilot_agreed') enqueue({ ...ev, at: clock + 20, duplicate_of_fault: true }, { force: true });
    }
  }
}
