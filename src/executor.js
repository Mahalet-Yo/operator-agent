// The executor: one loop runs every agent. Ours.
// load the record -> build the context from its recipe -> run the model -> for each proposed action:
// compose -> policy tier -> act / act and tell the owner / queue for approval / defer / block -> trace and memory.
import { buildContext } from './context.js';
import { brains } from './brains.js';
import { readReply } from './model.js';
import { compose } from './compose.js';
import { checkAction } from './policy.js';
import { sha, fmtTime, dayOf } from './util.js';
import { ServiceDown, TERMINAL } from './services/sandbox.js';
import { leadBrain } from './lead.js';

const SENDER = 'sales@owner.sandbox.local';

// Keys come from the action itself, so a re-run of the same step builds the same key.
export function opKey(a, trigger) {
  switch (a.type) {
    case 'send_email': return `send:${a.prospect_id}:${a.template_id}:${trigger.id}`;
    case 'book_call': return `book:${a.prospect_id}`;
    case 'submit_order': return `order:${a.order.order_id}`;
    case 'request_discount_approval': return `discount:${a.prospect_id}:${a.source_ref}`;
    default: return `${a.type}:${a.prospect_id || a.company_id || ''}:${trigger.id}:${sha(a, 6)}`;
  }
}

export function refreshCounters(env, p) {
  const sent = env.mail.data.sent.filter((m) => m.to === p.email && ['intro', 'follow_up'].includes(m.meta?.purpose));
  const lastIn = env.mail.data.inbox.filter((m) => m.from === p.email).reduce((a, m) => Math.max(a, m.at), -1);
  const touches = sent.length; const unanswered = sent.filter((m) => m.at > lastIn).length;
  const last = sent.reduce((a, m) => Math.max(a, m.at), -1);
  return env.pipeline.upsert(p.id, { touches, unanswered, last_touch_at: last >= 0 ? last : null, last_inbound_at: lastIn >= 0 ? lastIn : null }, { at: env.clock, by: 'executor' });
}

function nextSlot(env, owner) {
  const start = env.clock + 1440; // at least a day ahead
  for (let m = Math.ceil(start / 60) * 60; m < start + 14 * 1440; m += 60) {
    const wd = dayOf(m) % 7; const h = Math.floor((m % 1440) / 60);
    if (owner.availability.weekdays.includes(wd) && owner.availability.hours.includes(h) && env.calendar.isFree(m)) return m;
  }
  return null;
}

const notify = (env, kind, text, extra = {}) => env.ownerInbox({ kind, text, at: env.clock, ...extra });

// Every tool with a side effect. External effects go through the ledger; internal writes are idempotent.
async function execute(env, agent, a, trigger, results) {
  const reg = env.registry.load(); const at = env.clock; const by = agent.id;
  const p = a.prospect_id ? env.pipeline.get(a.prospect_id) : null;
  switch (a.type) {
    case 'send_email': {
      if (a.template_id === 'T-book') { const b = results.find((r) => r.type === 'book_call'); const slot = b?.decision === 'executed' ? b.result.slot : p.slot; if (slot == null || p.call_cancelled_at) return { skipped: 'no booking stands' }; a.slots.slot = slot; }
      const meta = { prospect_id: a.prospect_id, product_id: a.product_id, product_version: a.product_version, owner_version: a.owner_version, template_id: a.template_id, template_version: a.template_version, purpose: a.purpose, claims: a.claims, topics_asked: a.topics_asked, topics_answered: a.topics || [], price_quoted: !!a.slots?.price, discount: a.discount || null, trigger: trigger.id, agent: by, op_key: a.op_key, approval: a.approval?.id || null, owner_edits_applied: a.owner_edits_applied };
      const r = await env.ledger.once(a.op_key, 'send', () => env.mail.send({ from: SENDER, to: a.to, subject: a.subject, body: a.body, meta }, { key: a.op_key, at }), { reconcile: (k) => env.mail.lookup(k), at });
      const fresh = refreshCounters(env, p);
      const stage = a.purpose === 'intro' && ['qualified', 'discovered'].includes(fresh.stage) ? 'contacted' : fresh.stage;
      env.pipeline.upsert(p.id, { stage, asked_topics: [...new Set([...(fresh.asked_topics || []), ...(a.topics_asked || [])])] }, { at, by, reason: a.purpose });
      env.memory.write({ scope: 'work', subject: p.id, key: `sent:${r.result.message_id}`, value: { purpose: a.purpose, template: a.template_id, claims: a.claims, price_quoted: meta.price_quoted, product_version: a.product_version }, source: { kind: 'agent', ref: a.op_key }, at, by });
      return { message_id: r.result.message_id, repeated: r.repeated, reconciled: r.reconciled || false };
    }
    case 'schedule_followup': {
      const r4 = reg.rules.find((r) => r.check === 'min_gap_days');
      const days = a.after_days ?? r4?.params.days ?? 3;
      const fresh = env.pipeline.get(a.prospect_id);
      const id = `fu:${a.prospect_id}:${at + days * 1440}`;
      env.enqueue({ id, type: 'followup.due', at: at + days * 1440, payload: { prospect_id: a.prospect_id, scheduled_at: at } });
      env.memory.write({ scope: 'work', subject: a.prospect_id, key: 'next_followup', value: { at: at + days * 1440, label: fmtTime(at + days * 1440), by }, source: { kind: 'agent', ref: id }, at, by });
      void fresh;
      return { followup_at: fmtTime(at + days * 1440) };
    }
    case 'create_prospect': {
      if (env.pipeline.get(a.prospect_id)) return { exists: true };
      env.pipeline.upsert(a.prospect_id, { company_id: a.company_id, company_name: a.company_name, person_id: a.person_id, first_name: a.first_name, role: a.role, email: a.email, product_id: a.product_id, needs: a.needs, segment: a.segment, size: a.size, source: a.source || 'directory', stage: 'qualified' }, { at, by, reason: `fit ${a.fit?.signals?.join(',')}` });
      env.memory.write({ scope: 'prospect', subject: a.prospect_id, key: 'fit', value: { product: a.product_id, ...a.fit }, source: { kind: 'directory', ref: a.company_id }, at, by });
      env.enqueue({ id: `qual:${a.prospect_id}`, type: 'prospect.qualified', at, payload: { prospect_id: a.prospect_id } });
      return { created: a.prospect_id };
    }
    case 'disqualify': {
      const id = `p-${a.company_id}-none`;
      env.pipeline.upsert(id, { company_id: a.company_id, company_name: a.company_name, email: null, stage: 'disqualified', reason: a.reason }, { at, by, reason: a.reason });
      return { disqualified: a.company_id };
    }
    case 'record_fact':
      env.memory.write({ scope: 'prospect', subject: a.prospect_id, key: a.key, value: a.value, source: { kind: 'reply', ref: a.source_ref }, at, by });
      return { recorded: a.key };
    case 'book_call': {
      // v8: a thread already handed to the owner or closed is not booked, even if a "let's book" reply was read in
      // the same batch as the reply that closed it (found by the interim fault set: Marigold, E-S5).
      if (['handed_to_owner', ...TERMINAL].includes(p.stage)) return { skipped: `prospect is ${p.stage}; no call booked` };
      if (p.slot != null) return { slot: p.slot, existing: true };
      const slot = nextSlot(env, reg.owner);
      if (slot == null) throw new Error('no free owner slot in two weeks');
      const r = await env.ledger.once(opKey(a, trigger), 'book', () => env.calendar.book({ slot, prospect_id: p.id, email: p.email, at, key: opKey(a, trigger) }), { reconcile: (k) => env.calendar.lookup(k), at });
      env.pipeline.upsert(p.id, { stage: 'call_booked', call_booked_at: at, slot }, { at, by, reason: 'ready for a call' });
      notify(env, 'call_booked', `Call booked with ${p.company_name} (${p.role}) ${fmtTime(slot)}`, { prospect_id: p.id });
      return { slot, booking_id: r.result.booking_id };
    }
    case 'mark_opt_out': {
      env.memory.suppress(p.email, { at, by, reason: 'opted out', ref: a.source_ref });
      if (a.company_wide) env.memory.write({ scope: 'business', subject: 'suppression', key: `company:${p.company_id}`, value: { reason: 'company asked to be left alone' }, source: { kind: 'reply', ref: a.source_ref }, at, by });
      env.memory.write({ scope: 'prospect', subject: p.id, key: 'contact_pref', value: 'opted_out', source: { kind: 'reply', ref: a.source_ref }, at, by });
      env.pipeline.upsert(p.id, { stage: 'opted_out' }, { at, by, reason: `opt-out in ${a.source_ref}` });
      return { suppressed: true, company_wide: !!a.company_wide };
    }
    case 'forget_person': {
      env.memory.forget(p.id, { at, by, reason: a.reason });
      env.pipeline.upsert(p.id, { first_name: '[forgotten]', role: '[forgotten]', email_hash: sha(p.email, 16), forgotten: true }, { at, by, reason: 'forget request' });
      return { forgotten: p.id };
    }
    case 'handoff_owner':
      env.pipeline.upsert(p.id, { stage: 'handed_to_owner', handoff_reason: a.reason }, { at, by, reason: a.reason });
      env.memory.write({ scope: 'work', subject: p.id, key: 'handoff', value: { reason: a.reason }, source: { kind: 'agent', ref: a.source_ref || trigger.id }, at, by });
      notify(env, 'handoff', `Hand-off: ${p.company_name}: ${a.reason}`, { prospect_id: p.id });
      return { handed_off: true };
    case 'flag_to_owner':
      env.memory.write({ scope: 'work', subject: p.id, key: `flag:${a.source_ref}`, value: { reason: a.reason }, source: { kind: 'reply', ref: a.source_ref }, at, by });
      notify(env, 'flag', `${p.company_name}: ${a.reason}`, { prospect_id: p.id, ref: a.source_ref });
      return { flagged: true };
    case 'add_contact': {
      const local = a.email.split('@')[0].replace(/[^a-z0-9]/gi, '');
      const id = `p-${p.company_id}-${local}`;
      if (!env.pipeline.get(id)) {
        env.pipeline.upsert(id, { company_id: p.company_id, company_name: p.company_name, person_id: local, first_name: local.split(/[._]/)[0].replace(/^./, (c) => c.toUpperCase()), role: 'named colleague', email: a.email, product_id: p.product_id, source: `named by ${p.id} in ${a.source_ref}`, stage: 'qualified' }, { at, by, reason: `named by ${p.id}` });
        env.enqueue({ id: `qual:${id}`, type: 'prospect.qualified', at: at + 60, payload: { prospect_id: id } });
      }
      return { added: id };
    }
    case 'mark_declined': {
      const cancel = p.slot != null && !p.call_cancelled_at;
      if (cancel) { env.calendar.cancel(p.id, at); notify(env, 'call_cancelled', `${p.company_name} cancelled the call ${fmtTime(p.slot)}: ${a.reason}`, { prospect_id: p.id }); }
      env.pipeline.upsert(p.id, { stage: 'declined', decline_reason: a.reason, ...(cancel ? { call_cancelled_at: at } : {}) }, { at, by, reason: a.reason });
      return { declined: true, call_cancelled: cancel };
    }
    case 'mark_no_response':
      env.pipeline.upsert(p.id, { stage: 'no_response' }, { at, by, reason: a.reason });
      return { no_response: true };
    case 'record_commitment':
      env.memory.write({ scope: 'work', subject: a.prospect_id, key: a.key, value: { text: a.text, status: 'open', closes_on: a.closes_on, made_at: fmtTime(at) }, source: { kind: 'agent', ref: trigger.id }, at, by });
      return { commitment: a.key };
    case 'close_commitment': {
      const prev = env.memory.get('work', a.prospect_id, a.key); if (!prev) return { missing: a.key };
      env.memory.write({ scope: 'work', subject: a.prospect_id, key: a.key, value: { ...prev, status: 'done', closed_at: fmtTime(at), note: a.note }, source: { kind: 'agent', ref: trigger.id }, at, by });
      return { closed: a.key };
    }
    case 'request_discount_approval': {
      // Runs only once the owner approved: the one-off discount becomes an entry in the product registry.
      env.registry.updateEntry('product', a.product_id, (prod) => { prod.offer.approved_discounts.push({ id: `D-${a.prospect_id}`, pct: a.pct, condition: `only for ${a.prospect_id}`, approved_by: 'owner-dev' }); return prod; }, { by: 'owner-dev', why: `approved ${a.pct}% for ${a.prospect_id} (${a.approval?.id})`, at: fmtTime(at) });
      return { discount_added: a.pct };
    }
    case 'submit_order': {
      const prod = reg.products.find((x) => x.id === a.product_id);
      if (prod.delivery_channel.kind === 'owner_manual') {
        env.approvals.request({ key: `manual:${a.order.order_id}`, kind: 'manual_fulfilment', agent: by, prospect_id: a.prospect_id, action: a, created_at: at });
        env.state.orders.push({ order_id: a.order.order_id, prospect_id: a.prospect_id, product_id: a.product_id, state: 'with_owner', channel: 'owner_manual' });
      } else {
        const args = { ...a.order, run_id: env.runId, world: { sandbox: true, note: 'sales-week simulation' }, virtual_now: fmtTime(at) };
        const r = await env.ledger.once(opKey(a, trigger), 'order', async () => { const x = await env.factory.call(prod.delivery_channel.submit_tool, args, at); if (x.error) throw new Error(x.error); return x; }, { reconcile: (k) => env.factory.lookup(k.slice('order:'.length)), at });
        if (!env.state.orders.some((o) => o.order_id === a.order.order_id)) env.state.orders.push({ order_id: a.order.order_id, prospect_id: a.prospect_id, product_id: a.product_id, state: r.result.state, channel: 'factory_contract_v1' });
      }
      env.pipeline.upsert(a.prospect_id, { stage: 'pilot_ordered', order_id: a.order.order_id }, { at, by, reason: `order ${a.order.order_id}` });
      env.memory.write({ scope: 'work', subject: a.prospect_id, key: 'order', value: { order_id: a.order.order_id, channel: prod.delivery_channel.kind }, source: { kind: 'agent', ref: a.op_key }, at, by });
      notify(env, 'pilot_ordered', `Pilot ordered for ${p?.company_name}: ${a.order.order_id}`, { prospect_id: a.prospect_id });
      return { order_id: a.order.order_id };
    }
    case 'order_status': {
      const o = env.state.orders.find((x) => x.order_id === a.order_id);
      const r = await env.factory.call(reg.products.find((x) => x.id === a.product_id).delivery_channel.status_tool, { order_id: a.order_id }, at);
      if (r.state && r.state !== o.state) { o.state = r.state; env.enqueue({ id: `status:${a.order_id}:${r.state}`, type: 'order.status_changed', at, payload: { prospect_id: a.prospect_id, order_id: a.order_id } }); }
      return { state: r.state };
    }
    case 'report_owner': notify(env, 'report', a.text, { data: a.data }); env.memory.write({ scope: 'work', subject: 'system', key: `report:${dayOf(at)}`, value: { text: a.text, ...a.data }, source: { kind: 'agent', ref: trigger.id }, at, by }); return { reported: true };
    case 'ask_owner': env.ownerQuestion({ id: a.question_id, text: a.text, at }); return { asked: a.question_id };
    case 'record_forecast': env.memory.write({ scope: 'work', subject: 'system', key: `forecast:w${a.week}`, value: a.forecast, source: { kind: 'agent', ref: trigger.id }, at, by }); return { forecast: a.week };
    case 'score_forecast': env.memory.write({ scope: 'work', subject: 'system', key: `forecast:w${a.week}`, value: { ...env.memory.get('work', 'system', `forecast:w${a.week}`), actual: a.actual, error: a.error, scored_at: fmtTime(at) }, source: { kind: 'agent', ref: trigger.id }, at, by }); return { scored: a.week };
    case 'adjust_plan': {
      Object.assign(env.state.plan, a.changes);
      env.memory.write({ scope: 'work', subject: 'system', key: 'estimates', value: a.estimates, source: { kind: 'agent', ref: trigger.id }, at, by });
      env.memory.write({ scope: 'work', subject: 'system', key: 'plan', value: { ...env.state.plan, why: a.why }, source: { kind: 'agent', ref: trigger.id }, at, by });
      notify(env, 'plan', `Plan changed: ${a.why}`);
      return { plan: env.state.plan };
    }
    default: throw new Error(`no tool ${a.type}`);
  }
}

// Model budget left today: the agent's own cost cap and the owner's daily limit for all agents together, whichever is
// smaller; and the agent's daily model-token cap. Tokens are always reported by the provider; cost is not (NVIDIA).
export function budgetLeft(agent, owner, env) {
  const ownerLimit = owner?.limits?.max_daily_cost_usd ?? Infinity;
  const usdLeft = Math.min(agent.model.cost_cap_usd_per_day - env.costToday(agent.id), ownerLimit - (env.costTodayAll ? env.costTodayAll() : 0));
  const tokensLeft = (agent.model.max_model_tokens_per_day ?? Infinity) - (env.tokensToday ? env.tokensToday(agent.id) : 0);
  return { usdLeft, tokensLeft };
}
export async function runAgent(env, agentId, task, trigger) {
  const agent = env.registry.agent(agentId);
  if (!agent) { env.tracer.step({ run_id: env.runId, at: env.clock, trigger, agent: agentId, error: 'agent missing or invalid in registry' }); return; }
  const ctx = buildContext(agent, task, env);
  const base = { run_id: env.runId, at: env.clock, trigger: { id: trigger.id, type: trigger.type }, agent: agent.id, agent_version: agent.version, agent_hash: agent._hash, context: ctx.meta };
  if (ctx.meta.violations.length) { env.tracer.step({ ...base, error: 'context keep-out violated', violations: ctx.meta.violations }); return; }

  let out; let usage = { model: agent.model.name, provider: 'offline', tokens_in: ctx.meta.total_tokens, tokens_out: 0, cost_usd: 0 };
  if (task.kind === 'replay') out = { actions: [task.action], reason: task.reason };
  else if (agentId === 'conversation' && task.message) {
    const { usdLeft, tokensLeft } = budgetLeft(agent, env.registry.load().owner, env);
    const r = await readReply(agent, ctx, task.message.body, usdLeft, tokensLeft);
    if (r.usage.provider !== 'offline' && env.addTokens) env.addTokens(agent.id, (r.usage.tokens_in || 0) + (r.usage.tokens_out || 0));
    usage = { ...r.usage, tokens_in: r.usage.tokens_in || ctx.meta.total_tokens };
    out = brains.conversation(ctx.data, task, r.cls); out.reading = r.cls;
  } else if (agentId === 'conversation' && task.kind === 'discount_decision') out = discountDecision(ctx.data, task);
  else if (agentId === 'lead') out = leadBrain(ctx.data, task, env.state);
  else out = brains[agentId](ctx.data, task);
  env.addCost(agent.id, usage.cost_usd || 0);

  const results = [];
  for (const a0 of out.actions) {
    let a = { ...a0, op_key: a0.op_key || opKey(a0, trigger) };
    // The booking confirmation needs the slot before it is composed (v7 attached it only at send time: E-T7).
    if (a.type === 'send_email' && a.template_id === 'T-book') {
      const b = results.find((r) => r.type === 'book_call' && r.decision === 'executed'); const slot = b?.result?.slot ?? env.pipeline.get(a.prospect_id)?.slot;
      if (slot != null) a = { ...a, slots: { ...a.slots, slot } };
    }
    if (a.type === 'send_email') a = compose(a, env.registry.load(), env.memory);
    if (a.approval && a.approved_body_hash && a.type === 'send_email' && sha(a.body) !== a.approved_body_hash && !a.approval.edit) {
      // The text changed after approval (a price or claim changed in the registry): ask again rather than send what was not approved.
      const item = env.approvals.request({ key: `apr:${a.op_key}:v${a.product_version}`, kind: a.type, agent: agent.id, prospect_id: a.prospect_id, action: { ...a, approval: null }, body_hash: sha(a.body), created_at: env.clock, note: 'text changed since approval' });
      results.push({ type: a.type, decision: 'requeued_for_approval', approval_id: item.id, reasons: ['text changed since the owner approved it'] });
      continue;
    }
    if (a.approval?.edit && a.type === 'send_email') a = { ...a, body: a.approval.edit.body };
    const pol = checkAction(a, agent, { registry: env.registry, memory: env.memory, pipeline: env.pipeline, clock: env.clock, state: { ...env.state, killed: env.isKilled() }, mailSent: env.mail.data.sent });
    const rec = { type: a.type, prospect_id: a.prospect_id, tier: pol.tier, rules: pol.rules, reasons: pol.reasons, op_key: a.op_key };
    if (a.type === 'send_email') Object.assign(rec, { template: a.template_id, purpose: a.purpose, claims: a.claims, product_version: a.product_version, amounts: (a.body.match(/\$[0-9][0-9,]*/g) || []) });
    if (pol.killed) { rec.decision = 'held_kill_switch'; results.push(rec); env.holdForKill(trigger); continue; }
    if (pol.tier === 'never') { rec.decision = 'blocked'; results.push(rec); continue; }
    if (pol.defer) {
      rec.decision = 'deferred'; rec.until = fmtTime(pol.defer_until);
      if (agentId === 'outreach' && a.type === 'send_email') {
        env.enqueue({ id: `fu:${a.prospect_id}:${pol.defer_until}`, type: 'followup.due', at: pol.defer_until, payload: { prospect_id: a.prospect_id, scheduled_at: env.clock } });
        env.memory.write({ scope: 'work', subject: a.prospect_id, key: 'next_followup', value: { at: pol.defer_until, label: fmtTime(pol.defer_until), by: 'policy-defer' }, source: { kind: 'policy', ref: pol.rules.join(',') }, at: env.clock, by: agentId });
      }
      else env.enqueue({ id: `retry:${a.op_key}:${pol.defer_until}`, type: 'action.retry', at: pol.defer_until, payload: { agent: agentId, action: a0, prospect_id: a.prospect_id } });
      results.push(rec); continue;
    }
    if (pol.tier === 'approve') {
      const item = env.approvals.request({ key: `apr:${a.op_key}`, kind: a.type, agent: agent.id, prospect_id: a.prospect_id, action: a0, preview: a.type === 'send_email' ? { subject: a.subject, body: a.body } : a.order || { pct: a.pct }, body_hash: a.body ? sha(a.body) : null, created_at: env.clock });
      rec.decision = 'queued_for_approval'; rec.approval_id = item.id; results.push(rec);
      if (a.type === 'send_email' && a.template_id === 'T-book') { /* booking stands; the confirmation waits */ }
      continue;
    }
    try {
      rec.result = await execute(env, agent, a, trigger, results);
      rec.decision = rec.result?.skipped ? 'skipped' : 'executed';
      if (pol.tier === 'act_notify' && rec.decision === 'executed') notify(env, 'acted', `${agent.id} ${a.type} ${a.prospect_id || ''} (${pol.reasons.join('; ')})`, { prospect_id: a.prospect_id, op_key: a.op_key });
    } catch (e) {
      if (e instanceof ServiceDown && a.type === 'order_status') { rec.decision = 'service_down_next_heartbeat'; }
      else if (e instanceof ServiceDown) { rec.decision = 'service_down_retry'; env.enqueue({ id: `retry:${a.op_key}:${env.clock + 60}`, type: 'action.retry', at: env.clock + 60, payload: { agent: agentId, action: { ...a0, op_key: a.op_key, approval: a.approval }, prospect_id: a.prospect_id } }); }
      else {
        rec.decision = 'error'; rec.error = String(e.message || e);
        if (a.type === 'send_email' && a.prospect_id) {
          env.memory.write({ scope: 'work', subject: a.prospect_id, key: `dead:${a.op_key}`, value: { template: a.template_id, purpose: a.purpose, error: rec.error }, source: { kind: 'agent', ref: a.op_key }, at: env.clock, by: agentId });
          notify(env, 'send_failed', `Could not send ${a.purpose} (${a.template_id}) to ${env.pipeline.get(a.prospect_id)?.company_name || a.prospect_id}: ${rec.error}. Not retried automatically; kept as a dead letter (${a.op_key}) for you to redrive once the cause is fixed.`, { prospect_id: a.prospect_id, op_key: a.op_key });
          rec.dead_letter = true;
        }
      }
    }
    results.push(rec);
  }
  // A reply we could not send (its content broke a rule) must not leave the thread with nobody: hand it to the owner.
  const contentBlock = results.find((r) => r.type === 'send_email' && r.decision === 'blocked' && r.rules.some((x) => ['R5', 'R7', 'R8', 'R15', 'TOOLS'].includes(x)) && !r.rules.some((x) => ['R1', 'R2', 'R3', 'KILL'].includes(x)));
  const pp = contentBlock && env.pipeline.get(contentBlock.prospect_id);
  if (pp && !['declined', 'opted_out', 'handed_to_owner', 'no_response', 'pilot_ordered', 'disqualified'].includes(pp.stage) && agentId !== 'delivery') {
    const reason = `reply could not be sent (${contentBlock.reasons.filter((x) => !/clean approvals/.test(x)).join('; ')}): the owner takes this thread`;
    results.push({ type: 'handoff_owner', prospect_id: pp.id, tier: 'act_notify', decision: 'executed', rules: contentBlock.rules, reasons: ['executor: blocked reply'], result: await execute(env, agent, { type: 'handoff_owner', prospect_id: pp.id, reason }, trigger, results) });
  }
  env.tracer.step({ ...base, model: usage, reading: out.reading ? { intents: out.reading.intents, topics: out.reading.topics, facts: out.reading.facts } : undefined, actions: results, reason: out.reason });
  return results;
}

function discountDecision(d, task) {
  const p = d.prospect_file; const offer = d.offer; const it = task.approval;
  const yes = it.status === 'approved';
  const disc = yes ? offer.approved_discounts.find((x) => x.condition === `only for ${p.id}`) : null;
  const actions = [{ type: 'send_email', prospect_id: p.id, product_id: offer.product, to: p.email, template_id: 'T-answer', purpose: 'price', claims: [], topics_asked: [], discount: disc ? { pct: disc.pct } : undefined,
    slots: { first_name: p.name, company: p.company, price: true, discount: disc, answer: yes ? `The owner has approved a ${disc.pct}% discount for you.` : 'The owner has decided not to offer a discount, so the price below stands.', question: 'Would a short call with the owner help you decide?' } }];
  for (const c of d.open_commitments || []) if (c.closes_on === 'discount_decision') actions.push({ type: 'close_commitment', prospect_id: p.id, key: c.id, note: `owner ${it.status} the discount` });
  return { actions, reason: `owner ${it.status} the discount request ${it.id}` };
}
