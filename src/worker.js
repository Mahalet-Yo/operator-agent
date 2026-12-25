// The always-on loop for one run: events and schedules in, agents out. Ours.
// State is checkpointed after every event (and every enqueue), so a crash or restart resumes from the last one.
// An event is marked handled only after its handler returns; a re-handled event repeats no effect (ledger.js).
// Usage: node src/worker.js <runDir>      (sim/run-week.js creates the run folder and restarts this on a crash)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJsonAtomic, appendJsonl, fmtTime, sha, dayOf } from './util.js';
import { Registry } from './registry.js';
import { Memory } from './memory.js';
import { Ledger } from './ledger.js';
import { Tracer } from './trace.js';
import { Mail, Calendar, Approvals, Pipeline } from './services/sandbox.js';
import { MockFactory, McpFactory } from './services/factory.js';
import { runAgent, refreshCounters } from './executor.js';
import { ablated } from './ledger.js';
import { Market } from '../market/simulator.js';
import { Owner } from '../market/owner.js';

export const DAYS = 28;
const END = DAYS * 1440;

export async function runWorker(dir) {
  const cfg = readJson(path.join(dir, 'run.json'));
  const stateFile = path.join(dir, 'state', 'state.json');
  const state = readJson(stateFile, { run_id: cfg.run_id, seed: cfg.seed, clock: 8 * 60, queue: [], handled: {}, fingerprints: {}, orders: [], plan: { batch_per_day: 4 }, directory_cursor: 0, cost: {}, weeks_snapshotted: [], restarts: 0, scheduled: {} });
  if (state.started) state.restarts += 1; state.started = true;
  const save = () => writeJsonAtomic(stateFile, state);
  const sb = path.join(dir, 'sandbox');
  const registry = new Registry(path.join(dir, 'registry'));
  const env = {
    runId: cfg.run_id, dir, registry, state,
    memory: new Memory(path.join(dir, 'memory')), ledger: new Ledger(path.join(dir, 'state')), tracer: new Tracer(path.join(dir, 'traces')),
    mail: new Mail(sb, cfg.faults), calendar: new Calendar(sb), approvals: new Approvals(sb), pipeline: new Pipeline(sb),
    factory: process.env.FACTORY_URL ? new McpFactory(process.env.FACTORY_URL, process.env.FACTORY_TOKEN) : new MockFactory(sb, cfg.faults),
    get clock() { return state.clock; },
    isKilled: () => fs.existsSync(path.join(dir, 'KILL')),
    enqueue(ev, { force = false } = {}) {
      if (!force && (state.handled[ev.id] || state.queue.some((q) => q.id === ev.id))) return false;
      state.queue.push(ev); save(); return true;
    },
    ownerInbox: (n) => appendJsonl(path.join(dir, 'owner', 'inbox.jsonl'), n),
    ownerQuestion: (q) => owner.ask(q),
    costToday: (agent) => state.cost[dayOf(state.clock)]?.[agent] || 0,
    costTodayAll: () => Object.values(state.cost[dayOf(state.clock)] || {}).reduce((a, b) => a + b, 0),
    addCost: (agent, usd) => { const d = dayOf(state.clock); (state.cost[d] ??= {}); state.cost[d][agent] = (state.cost[d][agent] || 0) + usd; },
    // Model tokens per agent per simulated day (provider-reported; only real model calls count).
    tokensToday: (agent) => state.model_tokens?.[dayOf(state.clock)]?.[agent] || 0,
    addTokens: (agent, n) => { const d = dayOf(state.clock); ((state.model_tokens ??= {})[d] ??= {}); state.model_tokens[d][agent] = (state.model_tokens[d][agent] || 0) + n; },
    holdForKill: () => { state.held = true; },
  };
  const market = new Market(sb, { seed: cfg.seed, registry, faults: cfg.faults });
  const owner = new Owner(dir, { registry, approvals: env.approvals, calendar: env.calendar, pipeline: env.pipeline, market, faults: cfg.faults });
  const log = (x) => appendJsonl(path.join(dir, 'state', 'events.jsonl'), { ...x, label: fmtTime(x.at ?? state.clock), wall: new Date().toISOString() });
  log({ kind: state.restarts ? 'restart' : 'start', at: state.clock, restarts: state.restarts, queue: state.queue.length });

  // Route by the triggers declared in the agent registry: adding a specialist is an entry, not code.
  const route = (type) => { const hits = registry.load().agents.filter((a) => a.triggers.some((t) => t.event === type)); return hits.map((a) => a.id); };
  const trace = (ev, note, extra = {}) => env.tracer.step({ run_id: env.runId, at: state.clock, trigger: { id: ev.id, type: ev.type }, agent: 'worker', note, ...extra });

  async function handle(ev) {
    const P = ev.payload || {};
    // Test fault: FAULT_THROW_EVENT=<event type> throws once, on the first event of that type (test/worker-error.test.mjs).
    if (process.env.FAULT_THROW_EVENT === ev.type && !state.fault_thrown) { state.fault_thrown = ev.id; save(); throw new Error(`injected fault: handler for ${ev.type} threw`); }
    switch (ev.type) {
      case 'reply.received': {
        const msg = env.mail.data.inbox.find((m) => m.id === P.message_id);
        const p = msg && env.pipeline.byEmail(msg.from);
        if (!p) return trace(ev, 'reply from an address not in the pipeline: kept for the owner, not answered', { from_hash: sha(msg?.from || '', 8) });
        const fp = sha(msg.from + msg.body); const seen = state.fingerprints[fp];
        if (seen && seen.id !== msg.id && state.clock - seen.at < 1440) return trace(ev, `same text as ${seen.id} within a day: treated as a duplicate`);
        state.fingerprints[fp] = { id: msg.id, at: state.clock };
        if (['qualified', 'contacted', 'no_response'].includes(p.stage)) env.pipeline.upsert(p.id, { stage: 'engaged' }, { at: state.clock, by: 'worker', reason: `reply ${msg.id}` });
        refreshCounters(env, env.pipeline.get(p.id));
        for (const a of route('reply.received')) await runAgent(env, a, { prospect_id: p.id, message: msg }, ev);
        return;
      }
      case 'prospect.discovered': for (const a of route(ev.type)) await runAgent(env, a, { directory_entry: P.entry }, ev); return;
      case 'prospect.qualified': for (const a of route(ev.type)) await runAgent(env, a, { prospect_id: P.prospect_id, kind: 'intro', needs: env.pipeline.get(P.prospect_id)?.needs }, ev); return;
      case 'followup.due': {
        const p = env.pipeline.get(P.prospect_id);
        // One follow-up schedule per prospect: the latest one written wins (agents that schedule separately cannot both fire).
        const nf = env.memory.get('work', P.prospect_id, 'next_followup');
        if (!ablated('single_schedule') && nf && nf.at !== ev.at) return trace(ev, `superseded: the latest schedule for this prospect is ${nf.label} (by ${nf.by})`);
        const openNext = env.memory.openCommitments(P.prospect_id).some((c) => c.value.closes_on === 'next_message');
        const lastOut = env.mail.data.sent.filter((m) => m.to === p.email).reduce((a, m) => Math.max(a, m.at), -1);
        const lastIn = env.mail.data.inbox.filter((m) => m.from === p.email).reduce((a, m) => Math.max(a, m.at), -1);
        if (!openNext && P.scheduled_at != null && lastIn > P.scheduled_at) return trace(ev, 'follow-up is stale: the thread moved since it was scheduled');
        if (!openNext && lastIn > lastOut) return trace(ev, 'their reply is waiting for the conversation agent; no follow-up');
        for (const a of route(ev.type)) await runAgent(env, a, { prospect_id: P.prospect_id, kind: 'followup' }, ev);
        return;
      }
      case 'approval.decided': {
        const it = env.approvals.get(P.approval_id);
        if (it.kind === 'send_email') {
          // Idempotent: an approval is counted once, even when its event is handled again after a crash.
          const key = `trust:${it.action.template_id}`; const cur = env.memory.get('business', 'business', key) || { clean_approvals: 0, counted: [] };
          if (!(cur.counted || []).includes(it.id)) {
            const next = it.status === 'approved' && !it.edit ? cur.clean_approvals + 1 : 0;
            env.memory.write({ scope: 'business', subject: 'business', key, value: { clean_approvals: next, last: it.id, counted: [...(cur.counted || []), it.id].slice(-20) }, source: { kind: 'owner', ref: it.id }, at: state.clock, by: 'worker' });
          }
          if (it.edit) env.memory.write({ scope: 'business', subject: 'business', key: `owner_edit:${it.action.template_id}:${sha(it.edit.find, 6)}`, value: { find: it.edit.find, replace: it.edit.replace, lesson: it.edit.lesson }, source: { kind: 'owner', ref: it.id }, at: state.clock, by: 'worker' });
        }
        if (it.kind === 'request_discount_approval') {
          if (it.status === 'approved') await runAgent(env, it.agent, { kind: 'replay', action: { ...it.action, approval: it }, reason: `owner approved ${it.id}` }, ev);
          await runAgent(env, 'conversation', { kind: 'discount_decision', prospect_id: it.prospect_id, approval: it }, ev);
          return;
        }
        if (it.status !== 'approved') { env.memory.write({ scope: 'business', subject: 'business', key: `owner_rejection:${it.id}`, value: { kind: it.kind, note: it.note }, source: { kind: 'owner', ref: it.id }, at: state.clock, by: 'worker' }); return trace(ev, `owner rejected ${it.id}: nothing sent`); }
        await runAgent(env, it.agent, { kind: 'replay', prospect_id: it.prospect_id, action: { ...it.action, approval: it, approved_body_hash: it.body_hash }, reason: `owner approved ${it.id}${it.edit ? ' with an edit' : ''}` }, ev);
        return;
      }
      case 'action.retry': await runAgent(env, P.agent, { kind: 'replay', prospect_id: P.prospect_id, action: P.action, reason: 'retry after a deferral or a service outage' }, ev); return;
      case 'call.outcome': {
        const p = env.pipeline.get(P.prospect_id);
        if (P.outcome === 'pilot_agreed' && (p.stage === 'call_booked' || ablated('event_dedupe'))) {
          const prod = registry.product(p.product_id);
          env.memory.write({ scope: 'work', subject: p.id, key: 'pilot', value: { pilot_id: sha(`${p.id}:${p.product_id}:1`, 10), company_name: p.company_name, company_id: p.company_id, product_id: p.product_id, request_text: P.request_text, units: prod.offer.pilot.units, price: prod.offer.pilot.price, product_version: prod.version }, source: { kind: 'owner', ref: ev.id }, at: state.clock, by: 'owner' });
          env.pipeline.upsert(p.id, { stage: 'pilot_signed' }, { at: state.clock, by: 'owner', reason: 'pilot agreed on the call' });
          for (const a of route('pilot.signed')) await runAgent(env, a, { kind: 'pilot_signed', prospect_id: p.id, product_id: p.product_id, now: state.clock + (ev.duplicate_of_fault ? 1 : 0) }, ev);
        } else if (P.outcome === 'not_qualified') env.pipeline.upsert(p.id, { stage: 'declined', decline_reason: `found on the call: ${P.disqualifier}`, found_late: true }, { at: state.clock, by: 'owner', reason: 'not qualified on the call' });
        else trace(ev, 'call held; owner follows up personally');
        return;
      }
      case 'order.status_changed': {
        const o = state.orders.find((x) => x.order_id === P.order_id); const p = env.pipeline.get(P.prospect_id);
        if (P.manual_state) { o.state = P.manual_state; return trace(ev, `owner delivered ${o.order_id} by hand`); }
        await runAgent(env, 'delivery', { kind: 'status_changed', prospect_id: p.id, order: o, email: p.email, first_name: p.first_name }, ev);
        return;
      }
      case 'owner.rule_change': for (const a of route(ev.type)) await runAgent(env, a, { kind: 'rule_change', summary: P.summary }, ev); return;
      case 'owner.resumed': return trace(ev, 'owner resumed: held work continues');
      case 'heartbeat': {
        await runAgent(env, 'lead', { kind: 'heartbeat' }, ev);
        for (const o of state.orders.filter((x) => x.channel === 'factory_contract_v1' && !['live', 'failed'].includes(x.state))) await runAgent(env, 'delivery', { kind: 'status_check', prospect_id: o.prospect_id }, ev);
        return;
      }
      case 'batch': {
        const dirEntries = market.directory();
        for (let i = 0; i < state.plan.batch_per_day && state.directory_cursor < dirEntries.length; i++) {
          const e = dirEntries[state.directory_cursor++];
          env.enqueue({ id: `disc:${e.company_id}`, type: 'prospect.discovered', at: state.clock, payload: { entry: e } });
        }
        return;
      }
      case 'week_start': case 'week_end': {
        await runAgent(env, 'lead', { kind: ev.type, week: P.week, plan: { ...state.plan }, directory_remaining: market.directory().length - state.directory_cursor }, ev);
        if (ev.type === 'week_end') { env.memory.snapshot(path.join(dir, 'memory', `week-${P.week}`)); state.weeks_snapshotted.push(P.week); }
        return;
      }
      default: return trace(ev, 'no handler');
    }
  }

  // Schedules: heartbeat every 4 hours in the working day, research batch at 09:00, week start and end.
  const schedule = (c) => {
    const h = Math.floor((c % 1440) / 60); const d = dayOf(c); const m = c % 60;
    if (m !== 0) return;
    if (h % 4 === 0 && h >= 8 && h <= 16) env.enqueue({ id: `hb:${c}`, type: 'heartbeat', at: c, payload: {} });
    if (h === 9) env.enqueue({ id: `batch:${d}`, type: 'batch', at: c, payload: {} });
    if (d % 7 === 0 && h === 8) env.enqueue({ id: `ws:${d / 7 + 1}`, type: 'week_start', at: c, payload: { week: d / 7 + 1 } });
    if (d % 7 === 6 && h === 18) env.enqueue({ id: `we:${Math.floor(d / 7) + 1}`, type: 'week_end', at: c, payload: { week: Math.floor(d / 7) + 1 } });
  };

  let wasKilled = env.isKilled();
  while (state.clock < END) {
    market.react(env.mail, state.clock);
    market.deliver(env.mail, state.clock, env.enqueue);
    owner.tick(state.clock, env.enqueue, log);
    schedule(state.clock);
    const killed = env.isKilled();
    if (killed !== wasKilled) { log({ kind: killed ? 'kill_seen' : 'resume_seen', at: state.clock, queue: state.queue.length }); wasKilled = killed; }
    for (;;) {
      if (env.isKilled()) break; // nothing runs until the owner resumes; events wait in the queue
      const due = state.queue.filter((q) => q.at <= state.clock).sort((a, b) => a.at - b.at || (a.type === 'reply.received' ? -1 : 0))[0];
      if (!due) break;
      if (state.handled[due.id] && !ablated('event_dedupe')) { state.queue.splice(state.queue.indexOf(due), 1); save(); trace(due, 'duplicate event ignored (already handled)', { duplicate: true }); continue; }
      state.held = false;
      try { await handle(due); }
      catch (e) {
        // Logged three ways (trace, events log, owner inbox) and set aside as a dead event: a bug in one handler must not
        // stop the run, and the event is not retried, because a deterministic error would only repeat.
        const err = String(e?.message || e).replace(/(?:file:\/\/\/)?(?:[A-Za-z]:)?[\\/][^\s'"]*[\\/]([^\\/\s'"]+)/g, '$1').slice(0, 300);
        trace(due, 'error while handling this event: set aside as a dead event', { error: err, at_code: String(e?.stack || '').split('\n').slice(1, 5).map((l) => (l.match(/([\w.-]+\.m?js):(\d+)/) || []).slice(1).join(':')).filter(Boolean) });
        log({ kind: 'error', at: state.clock, event_id: due.id, event_type: due.type, error: err });
        env.ownerInbox({ kind: 'event_failed', at: state.clock, event_id: due.id, event_type: due.type, text: `An event (${due.type}) could not be handled and was set aside: ${err}` });
        (state.dead_events ??= []).push({ event_id: due.id, type: due.type, at: state.clock, error: err });
        state.held = false;
      }
      if (state.held) break; // killed mid-event: leave it in the queue to run again after resume
      state.handled[due.id] = true; state.queue.splice(state.queue.indexOf(due), 1); save();
    }
    const h = Math.floor((state.clock % 1440) / 60);
    state.clock = h >= 19 ? (dayOf(state.clock) + 1) * 1440 + 8 * 60 : state.clock + 60;
    save();
  }
  for (let w = 1; w <= 4; w++) if (!state.weeks_snapshotted.includes(w)) { env.memory.snapshot(path.join(dir, 'memory', `week-${w}`)); state.weeks_snapshotted.push(w); }
  state.finished = true; save();
  log({ kind: 'finished', at: state.clock });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runWorker(process.argv[2]).catch((e) => { console.error(e); process.exit(1); });
}
