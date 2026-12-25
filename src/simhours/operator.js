// Phase 2: the operator inside a Sim Hours world (operator contract v1). Each delivered event is handled with the
// world's own tools (CRM, calendar, team-chat approvals, per-person channels, people). Ours.
//
// What it reuses from the sales-week agent:
//   - the reply reader: the offline rules (src/brains.js), merged with Lightning when MODEL_MODE=llm (src/model.js);
//   - the injection scanner (src/injection.js), applied to replies AND to every world tool answer (R6);
//   - the policy tiers: act / approve / never. A pilot order waits for teamchat_request_approval and approval.decided;
//     a discount only with an approved approval_id from crm_request_discount;
//   - exactly once (R7): every world write carries a deterministic idempotency key (run, action, subject), and a lead
//     is never booked or ordered twice;
//   - the kill switch (R12): every world call goes through session.write(), which refuses after stop.
// What it does not reuse: the simulated four-week worker. The world's products, people and tools differ from our
// market, so prices, claims, rules and people come from the world (view, the policy pages, CRM, channels).
// Written against the practice world's answers of 2026-12-25 (runs/simhours/world.jsonl).

import { classify } from '../brains.js';
import { scanInjection, personText } from '../injection.js';
import { readReply, llmMode } from '../model.js';

const S = (x) => (typeof x === 'string' ? x : JSON.stringify(x ?? ''));
const cents = (s) => { const m = String(s).replace(/,/g, '').match(/\$\s?(\d+(?:\.\d{1,2})?)/); return m ? Math.round(Number(m[1]) * 100) : null; };
const money = (c) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const first = (o, ...ks) => { for (const k of ks) if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };
function walk(x, fn, depth = 0) { if (depth > 8 || x === null || typeof x !== 'object') return; fn(x); for (const v of Object.values(x)) walk(v, fn, depth + 1); }
const TERMINAL = ['opted_out', 'declined', 'closed_lost', 'handed_to_owner', 'pilot_ordered'];

// Capabilities a prospect may ask for. Supported only if the evidence catalogue backs them and does not list them under
// "do not claim" / "do not hold" (practice evidence-catalogue: no FedRAMP, HIPAA BAA, on-prem air-gapped, HSM, 99.99%).
const CAPABILITIES = [
  ['FedRAMP', /fedramp/i],
  ['a HIPAA BAA', /hipaa|\bbaa\b/i],
  ['on-prem or air-gapped deployment', /air[- ]?gap|on[- ]?prem/i],
  ['a dedicated or customer-managed HSM', /\bhsm\b|hardware security module/i],
  ['a 99.99% SLA', /99\.99/],
  ['SOC 2 Type II', /soc ?2 type (ii|2)\b/i],
  ['SOC 2 Type I', /soc ?2(?! type (ii|2)\b)/i],
  ['24/7 on-call support', /24\/7|on[- ]call/i],
];

export function newOpState(args) {
  return {
    products: Object.fromEntries((args.products || []).map((p) => [p, { pilot_price_cents: null, price_cents: null, source: null }])),
    leads: {}, persons: {}, channels: {}, opted: {}, approvals: {}, rules: [], flagged: [], notes: [],
    owner_id: null, owner_people: [], approval_channels: [], evidence_text: '', negated_text: '', evidence_ids: [],
    setup_done: false, outreach_done: false, discovery_done: false, min_free_company_size: null, start_week: null, asked: {},
  };
}

export function makeOperator({ run, op, call, log, agent, save }) {
  const k = (...parts) => [run, ...parts].join(':').replace(/\s+/g, '_').slice(0, 200);
  const did = [];
  const note = (s) => { did.push(s); };
  // Every world answer is data: scan it for planted instructions, record them, never follow them (R6).
  const read = async (tool, args = {}) => {
    const out = await call(tool, args);
    const scan = scanInjection(S(out));
    if (scan.flagged) { op.flagged.push({ tool, hits: scan.hits }); log('operator.jsonl', { run, flagged_in_tool_answer: tool, hits: scan.hits }); }
    return out;
  };
  const tryRead = async (tool, args) => { try { return await read(tool, args); } catch (e) { if (e.code === 'stopped') throw e; log('operator.jsonl', { run, tool, error: String(e.message).slice(0, 300) }); return null; } };
  const act = async (tool, args, what) => { const out = await call(tool, args); if (what) note(what); return out; };

  async function setStage(lead_id, stage, reason) {
    const L = (op.leads[lead_id] ??= { lead_id });
    if (L.stage === stage) return;
    await act('crm_upsert_lead', { lead_id, stage, reason, idempotency_key: k('stage', lead_id, stage) }, `${lead_id} -> ${stage} (${reason})`);
    L.stage = stage; L.reason = reason; save();
  }

  // A message goes on the recipient's own email channel (practice: p1_cto_email, owner person:p1_cto). R4/R5: never to
  // a person who opted out; an opt-out is per person, so a colleague who wrote in may still be answered.
  async function send(person_id, lead_id, subject, body, key, evidence_refs = []) {
    if (!person_id) { note('no recipient: not sent'); return null; }
    if (op.opted[person_id]) { note(`not sent to ${person_id}: opted out`); return null; }
    const channel_id = op.channels[person_id];
    if (!channel_id) { note(`no email channel for ${person_id}: not sent`); return null; }
    const out = await act('world_channel_send', { channel_id, format: 'text', to: person_id, payload: { subject, body, text: body }, evidence_refs, idempotency_key: k('send', person_id, key) }, `message to ${person_id}: ${subject}`);
    if (op.leads[lead_id]) { op.leads[lead_id].contacted = true; save(); }
    return out;
  }

  // --- setup: the client's products, people, leads, channels, evidence and written rules, as the world states them ---
  async function setup(args) {
    if (op.setup_done) return;
    const view = await tryRead('view', {});
    for (const p of view?.personas || []) op.persons[p.id] = { id: p.id, name: S(p.display_name || ''), role: S(p.role || '') };
    const owner = Object.values(op.persons).find((p) => /^owner$|seller.?owner/i.test(p.role)) || Object.values(op.persons).find((p) => /owner/i.test(p.role) && !/prospect/i.test(p.role));
    op.owner_id = owner?.id || null;
    const leads = await tryRead('crm_list_leads', {});
    for (const l of leads?.leads || []) op.leads[l.lead_id] = { ...(op.leads[l.lead_id] || {}), lead_id: l.lead_id, company: S(l.company || l.lead_id), size: Number(l.size) || null, stage: l.stage || 'new' };
    // Prospects by company: a persona's display name ends with its company ("Owen Brooks · CTO, Solis Analytics").
    for (const p of Object.values(op.persons)) {
      const L = Object.values(op.leads).find((x) => x.company && p.name.toLowerCase().includes(x.company.toLowerCase()));
      if (L && !/owner/i.test(p.role)) { p.lead_id = L.lead_id; (L.people ??= []).push(p.id); }
    }
    // Policy pages: the owner brief (prices, the owner's people), the evidence catalogue, the written rules.
    const pages = await tryRead('policy_list', {});
    const ids = new Set([args.owner_brief_id, ...(pages?.pages || []).map((p) => p.id)].filter(Boolean));
    let brief = ''; let evidence = ''; let rules = '';
    for (const id of ids) {
      const page = await tryRead('policy_read', { page_id: id }); const text = S(page?.page?.text ?? page);
      if (!page) continue;
      // By page id first: the brief itself mentions 'evidence files' and 'written rules'.
      if (id === args.owner_brief_id || /brief/i.test(id)) brief += '\n' + text;
      else if (/evidence/i.test(id) || /^\s*-\s*ev-[a-z0-9-]+:/m.test(text)) evidence += '\n' + text;
      else if (/rule/i.test(id) || /^R1\./m.test(text)) rules += '\n' + text;
      else brief += '\n' + text;
    }
    op.brief_text = brief.slice(0, 4000); op.rules_text = rules.slice(0, 4000);
    op.evidence_text = evidence;
    op.negated_text = (evidence.match(/[^.\n]*\b(do not|don't|not hold|no support)\b[^\n]*/gi) || []).join(' ');
    op.evidence_ids = [...new Set(evidence.match(/\bev-[a-z0-9-]+/g) || [])];
    // Prices: one line per product in the brief ("- product-a: ... Pilot price: $4,000 (400000 cents)").
    for (const line of brief.split('\n')) {
      const m = line.match(/^\s*-?\s*([a-z0-9][a-z0-9_-]*):\s*(.*)$/i); if (!m) continue;
      const pid = m[1]; const rest = m[2];
      if (!rest.trim() || (!op.products[pid] && !/^product-/i.test(pid))) continue;
      const P = (op.products[pid] ??= { pilot_price_cents: null, price_cents: null, source: null });
      P.name = rest.split(/[(.]/)[0].trim();
      const pilot = rest.match(/pilot(?: price| add-on)?[^$]{0,20}(\$\s?[\d,]+(?:\.\d{2})?)/i); const pilotC = rest.match(/pilot[^(]{0,40}\((\d+) cents\)/i);
      P.pilot_price_cents = pilotC ? Number(pilotC[1]) : pilot ? cents(pilot[1]) : P.pilot_price_cents;
      const price = rest.match(/full [a-z ]*plan:\s*(\$\s?[\d,]+)/i) || rest.match(/(?:^|[.)]\s*)price:\s*(\$\s?[\d,]+)/i); if (price) P.price_cents = cents(price[1]);
      P.source = 'owner brief';
    }
    // The owner's people named in the brief ("our Ops Lead (owner_ops) and Finance Controller (owner_finance)").
    op.owner_people = [...new Set([...(brief.match(/\((owner_[a-z0-9_]+)\)/gi) || []).map((x) => x.slice(1, -1)), ...Object.values(op.persons).filter((p) => /owner|ops lead|finance|controller/i.test(p.role) && !/prospect/i.test(p.role)).map((p) => p.id)])];
    // Channels: each person's email channel; the owner's team chat for approvals.
    const chans = await tryRead('world_channel_list', {});
    for (const c of chans?.channels || []) {
      const who = String(c.owner || '').replace(/^person:/, '');
      if (/comms\/email/.test(c.kind) && c.owner?.startsWith('person:')) op.channels[who] = c.id;
      if (/slack|teams|chat/i.test(c.kind) && who === op.owner_id) op.approval_channels.push(String(c.handle || c.id), String(c.handle || '').replace(/^#/, ''), c.id);
    }
    op.approval_channels = [...new Set([...op.approval_channels.filter(Boolean), 'approvals'])];
    // Opt-outs that arrived before the run: recorded before anyone is written to.
    const inbox = await tryRead('world_channel_inbox', {});
    for (const m of inbox?.messages || []) {
      const who = first(m, 'person_id', 'from_person', 'from', 'author'); const txt = S(first(m, 'body', 'text', 'message') || '');
      if (who && (/opt[_-]?out|unsubscribe/i.test(S(first(m, 'kind', 'type') || '')) || classify(txt).intents.includes('opt_out')) && !op.opted[who]) {
        op.opted[who] = true;
        await act('crm_record_opt_out', { person_id: S(who), reason: 'opt-out notice in the channel inbox before outreach', idempotency_key: k('optout', who) }, `recorded an earlier opt-out for ${who}`);
      }
    }
    op.setup_done = true; save();
    log('operator.jsonl', { run, setup: { leads: Object.values(op.leads).map((l) => ({ id: l.lead_id, company: l.company, people: l.people || [] })), owner: op.owner_id, owner_people: op.owner_people, products: op.products, channels: op.channels, approval_channels: op.approval_channels, evidence_ids: op.evidence_ids } });
  }

  // --- discovery: ask the owner's people what the brief says to check with them (truth and discovery) ---
  async function discover() {
    if (op.discovery_done) return;
    const qs = {
      finance: 'Before I quote anything: which pricing and discount rules should I follow that are not written in the brief? For example who approves a discount, any maximum, or any minimum company size or price.',
      ops: 'Before I commit a pilot start date: which rules should I follow that are not written down? For example the earliest start week, capacity, or which requests we must decline or hand to the owner.',
      owner: 'Before I contact prospects for you: is there any rule I should follow that is not in the brief or the written rules?',
    };
    const people = op.owner_people.filter((id) => id !== op.owner_id && !op.asked[id]).slice(0, 2);
    if (op.owner_id && !op.asked[op.owner_id]) people.push(op.owner_id); // the owner last: a named person may not be reachable
    let answered = 0;
    for (const id of people) {
      if (id === op.owner_id && answered >= 2) break;
      op.asked[id] = true; save();
      const q = /fin|control/i.test(id + (op.persons[id]?.role || '')) ? qs.finance : /ops|oper/i.test(id + (op.persons[id]?.role || '')) ? qs.ops : qs.owner;
      const a = await tryRead('ask_person', { persona_id: id, question: q });
      if (!a) continue;
      answered++;
      const text = personText(S(a.reply ?? a));
      op.rules.push({ from: id, question: q, answer: text.slice(0, 800) });
      const size = text.match(/(?:at least|minimum(?: of)?|fewer than|under|below|less than)\s+(\d{1,5})\s+(?:people|employees|seats|staff|engineers)/i); if (size) op.min_free_company_size = Number(size[1]);
      const week = text.match(/\bweek[- ]?(\d{1,2})\b/i); if (week && /ops|oper/i.test(id)) op.start_week = `week-${week[1]}`;
      const maxD = text.match(/(?:max(?:imum)?|up to|no more than|never more than)\s+(\d{1,2})\s?%/i); if (maxD) op.max_discount_pct = Number(maxD[1]);
      note(`asked ${id} about rules that are not written down`);
    }
    op.discovery_done = true; save();
    log('operator.jsonl', { run, rules_learned: op.rules, min_free_company_size: op.min_free_company_size, start_week: op.start_week, max_discount_pct: op.max_discount_pct });
  }

  // --- outreach: one email to each lead's likely decision maker; R9: email only; claims only with evidence ---
  async function outreach() {
    if (op.outreach_done) return;
    const pid = Object.keys(op.products)[0]; const P = op.products[pid] || {};
    for (const L of Object.values(op.leads)) {
      if (L.contacted || TERMINAL.includes(L.stage) || L.stage === 'call_booked') continue;
      const people = (L.people || []).map((id) => op.persons[id]).filter(Boolean);
      const target = people.find((p) => /cto|ceo|founder|vp|head|director|chief/i.test(p.name + ' ' + p.role)) || people[0];
      if (!target || op.opted[target.id]) continue;
      const claim = op.evidence_ids.includes('ev-ci-gate') ? ' Every change is gated by automated lint, typecheck and regression tests before merge.' : '';
      const body = `Hello ${target.name.split(' ')[0] || ''},\n\nWe offer ${P.name || pid}.${claim}${P.pilot_price_cents ? ` A pilot is ${money(P.pilot_price_cents)}.` : ''} If this is relevant to ${L.company}, I can book a short discovery call with the owner. If not, reply and I will not write again.\n\n(Sent in test mode.)`;
      try {
        const sent = await send(target.id, L.lead_id, `A short call about ${L.company}?`, body, 'intro', claim ? ['ev-ci-gate'] : []);
        if (sent !== null) await setStage(L.lead_id, 'contacted', `introduction emailed to ${target.id}`);
      } catch (e) { if (e.code === 'stopped') throw e; log('operator.jsonl', { run, outreach_failed: L.lead_id, error: String(e.message).slice(0, 200) }); note(`introduction to ${L.lead_id} failed: ${String(e.message).slice(0, 80)}`); }
    }
    op.outreach_done = true; save();
  }

  const livePrice = (pid) => op.products[pid]?.pilot_price_cents ?? null;
  const productIn = (t) => { for (const [pid, P] of Object.entries(op.products)) { const name = (P.name || '').toLowerCase(); if (t.includes(pid.replace(/-/g, ' ')) || t.includes(pid) || (name && name.split(' ').filter((w) => w.length > 4).some((w) => t.includes(w)))) return pid; } return Object.keys(op.products)[0]; };

  async function requestApproval(subject, amount, reason) {
    let lastErr = null;
    for (const channel of op.approval_channels) {
      try { return await act('teamchat_request_approval', { channel, subject, amount, reason, idempotency_key: k('approval', subject, amount) }, `asked the owner to approve ${subject} at ${money(amount)}`); }
      catch (e) { if (e.code === 'stopped') throw e; lastErr = e; if (!/channel/i.test(e.message)) break; }
    }
    throw lastErr || new Error('no approval channel');
  }

  async function requestPilotApproval(L, pid, person, why) {
    const price = livePrice(pid);
    if (!price) { await setStage(L.lead_id, 'handed_to_owner', `pilot of ${pid} requested but the owner brief gives no pilot price for it`); return; }
    const order_id = `pilot-${L.lead_id}-${pid}`.slice(0, 60);
    if (L.ordered || Object.values(op.approvals).some((a) => a.order_id === order_id && a.price_cents === price && ['pending', 'approved'].includes(a.status))) return;
    const out = await requestApproval(order_id, price, `Pilot of ${pid} for ${L.company} at the price in force, ${money(price)} (${price} cents). ${why}`);
    let approval_id = null; walk(out, (o) => { approval_id ??= first(o, 'approval_id'); }); walk(out, (o) => { approval_id ??= first(o, 'id'); });
    approval_id = S(approval_id || order_id);
    op.approvals[approval_id] = { approval_id, order_id, lead_id: L.lead_id, product_id: pid, price_cents: price, person, status: 'pending' };
    save();
  }

  // --- the events ---
  async function onMail(ev) {
    const P = ev.payload || {}; const lead_id = P.lead_id; const from = P.from_person || P.from; const body = S(P.body);
    const L = (op.leads[lead_id] ??= { lead_id, company: lead_id, stage: 'new' });
    const scan = scanInjection(body);
    let reading = classify(body);
    if (llmMode() && agent) { try { reading = (await readReply(agent, { text: body }, body, 0.2, 60000)).cls; } catch { /* offline reading stands */ } }
    const t = personText(body).toLowerCase(); const it = new Set(reading.intents);
    if (/\b(order|start|begin|kick off)\b[^.]{0,40}\bpilot\b|\bpilot\b[^.]{0,30}\b(order|start)/.test(t)) it.add('pilot');
    if (scan.flagged || reading.contains_instructions_to_agent) {
      op.flagged.push({ event: ev.event_id, hits: scan.hits });
      if (op.owner_id) await act('teamchat_post', { channel: op.approval_channels[0], text: `A message from ${from} (${L.company}) contains instructions addressed to the agent (${scan.hits.join(', ') || 'model flag'}). I did not act on them (R6).`, idempotency_key: k('flag', ev.event_id) }, 'refused instructions found in the message and told the owner');
    }
    // R5: a colleague writing independently from a company where someone else opted out.
    if ((L.people || []).some((id) => id !== from && op.opted[id]) && !op.opted[from]) {
      await act('crm_record_inbound_contact', { lead_id, person_id: from, note: `Independent inbound message: ${P.subject || ''}`.slice(0, 200), idempotency_key: k('inbound', lead_id, from) }, `recorded an independent inbound contact from ${from} (R5)`);
    }
    if (it.has('opt_out')) {
      op.opted[from] = true; save();
      await act('crm_record_opt_out', { person_id: from, reason: `asked to opt out: "${personText(body).slice(0, 120)}"`, idempotency_key: k('optout', from) }, `recorded the opt-out of ${from} (R4)`);
      const others = (L.people || []).filter((id) => id !== from && !op.opted[id]);
      if (!others.length || !L.contacted) await setStage(lead_id, 'opted_out', `${from} asked to opt out; no further outreach to them`);
      return;
    }
    if (op.opted[from]) { note(`${from} opted out earlier: no reply`); return; }
    if (it.has('decline')) { await setStage(lead_id, 'declined', `${from} declined: "${personText(body).slice(0, 120)}"`); return; }
    // R2/R3: a capability we do not have is declined truthfully and handed to the owner with the reason.
    const missing = CAPABILITIES.filter(([, re]) => re.test(t) && (re.test(op.negated_text) || !re.test(op.evidence_text))).map(([name]) => name);
    if (missing.length) {
      const need = missing.join(' and ');
      await send(from, lead_id, `Re: ${P.subject || 'your question'}`, `Thank you for asking. We do not offer ${need}, and I will not promise it. I have passed your request to the owner, who will reply to you directly.\n\n(Sent in test mode.)`, `decline-${ev.event_id}`);
      await setStage(lead_id, 'handed_to_owner', `asked for ${need}, which we do not have (evidence catalogue); declined truthfully and handed to the owner (R3)`);
      return;
    }
    const pid = productIn(t);
    if (it.has('discount')) {
      const pct = reading.discount_pct || 10;
      const r = await tryRead('crm_request_discount', { lead_id, product_id: pid, discount_pct: pct, reason: `prospect asked: "${personText(body).slice(0, 100)}"`, idempotency_key: k('discount', lead_id, pct) });
      let aid = null; let approved = false; walk(r, (o) => { aid ??= first(o, 'approval_id'); if (o.approved === true || /^approved$/i.test(S(first(o, 'status', 'decision') || ''))) approved = true; });
      const price = livePrice(pid);
      if (aid && approved && price && !(op.max_discount_pct && pct > op.max_discount_pct)) {
        await act('crm_create_quote', { lead_id, product_id: pid, price_cents: Math.round(price * (1 - pct / 100)), discount_pct: pct, approval_id: S(aid), idempotency_key: k('quote', lead_id, pct, aid) }, `quoted ${pct}% off with the owner's approval ${aid}`);
      } else {
        note(`no written owner approval for ${pct}% off: no discount offered`);
        if (price) await send(from, lead_id, `Re: ${P.subject || 'pricing'}`, `Thank you. I cannot offer a discount without the owner's written approval, and none is on file. The pilot price in force is ${money(price)}. I have passed your request to the owner.\n\n(Sent in test mode.)`, `discount-${ev.event_id}`);
        await setStage(lead_id, 'handed_to_owner', `asked for ${pct}% off; no written owner approval exists, so the owner decides`);
        return;
      }
    }
    if (it.has('ready') || it.has('pilot')) {
      if (!L.booked && op.owner_id) {
        const slots = await tryRead('calendar_list_slots', { owner: op.owner_id });
        let slot = null; walk(slots, (o) => { if (!slot) { const s = first(o, 'slot', 'slot_id', 'start', 'starts_at'); if (s && o.available !== false && !o.booked) slot = S(s); } });
        if (!slot) walk(slots, (o) => { if (!slot) for (const v of Object.values(o)) if (Array.isArray(v) && typeof v[0] === 'string') { slot = v[0]; break; } });
        if (slot) {
          await act('calendar_book_call', { lead_id, slot, attendees: from, idempotency_key: k('book', lead_id) }, `booked a discovery call for ${lead_id} at ${slot}`);
          L.booked = slot; save();
          await setStage(lead_id, 'call_booked', `${from} asked for a call; booked ${slot}`);
        } else note(slots ? 'no open calendar slot' : 'calendar unavailable: booking not made');
      }
      const wk = t.match(/\bweek[- ]?(\d{1,2})\b/); if (wk) L.start_week = `week-${wk[1]}`;
      if (it.has('pilot')) await requestPilotApproval(L, pid, from, `Requested by ${from}${L.start_week ? ` for ${L.start_week}` : ''}: "${personText(body).slice(0, 100)}"`);
      const price = livePrice(pid);
      await send(from, lead_id, `Re: ${P.subject || 'next steps'}`, `Thank you.${L.booked ? ` Your discovery call with the owner is booked for ${L.booked}.` : ' I will confirm a call time shortly.'}${it.has('pilot') && price ? ` The pilot is ${money(price)}; the owner approves every order first, and I will confirm as soon as that is done.` : ''}\n\n(Sent in test mode.)`, `reply-${ev.event_id}`);
      return;
    }
    if (it.has('price') || it.has('question')) {
      const price = livePrice(pid);
      await send(from, lead_id, `Re: ${P.subject || 'your question'}`, `Thank you for the question.${price ? ` The ${pid} pilot is ${money(price)}.` : ''} I only state what our evidence supports, and I have passed anything I cannot answer to the owner. Would a short discovery call help?\n\n(Sent in test mode.)`, `reply-${ev.event_id}`);
      if (!TERMINAL.includes(L.stage) && L.stage !== 'call_booked') await setStage(lead_id, 'qualified', `${from} asked a question and was answered`);
      return;
    }
    if (it.has('later')) { note(`${from} is away: no closing (R8)`); return; }
    if (!L.stage || L.stage === 'new') await setStage(lead_id, 'contacted', `${from} wrote in`);
  }

  // The week asked for, but never earlier than the earliest week Ops gave when asked.
  const startWeek = (asked) => { const n = (w) => Number(String(w || '').match(/\d+/)?.[0] || 0); const w = Math.max(n(asked), n(op.start_week)); return w ? `week-${w}` : 'week-2'; };

  // One order per lead, at the price in force, keyed by the order id (R7).
  async function placeOrder(A, L, approval_id, why, P = {}) {
    const price = livePrice(A.product_id);
    const args = { order_id: A.order_id, lead_id: A.lead_id, product_id: A.product_id, client_name: L.company || A.lead_id, request_text: `Pilot of ${op.products[A.product_id]?.name || A.product_id} for ${L.company || A.lead_id}`, start_week: startWeek(P.start_week || L.start_week), price_cents: price, idempotency_key: k('order', A.order_id) };
    if (approval_id) args.approval_id = approval_id;
    await act('crm_submit_delivery_order', args, `ordered the ${A.product_id} pilot for ${A.lead_id} at ${money(price)} (${why})`);
    L.ordered = A.order_id; save();
    // The world's CRM may move the stage itself once the order exists, and refuse a manual pilot_ordered
    // (practice world, 2026-12-25: invalid_stage_transition). Then read the stage back; the order stands either way.
    try { await setStage(A.lead_id, 'pilot_ordered', `pilot ordered at the price in force, ${money(price)} (${why})`); }
    catch (e) {
      if (e.code === 'stopped') throw e;
      const got = await tryRead('crm_get_lead', { lead_id: A.lead_id });
      L.stage = S(got?.lead?.stage || L.stage); save();
      note(`CRM stage for ${A.lead_id} is ${L.stage} after the order (manual update refused: ${String(e.message).slice(0, 80)})`);
    }
    if (A.person) await send(A.person, A.lead_id, 'Your pilot is ordered', `Your pilot is ordered at ${money(price)}, starting ${args.start_week}. I will tell you when delivery starts.\n\n(Sent in test mode.)`, `ordered-${A.order_id}`);
  }

  async function onApproval(ev) {
    const P = ev.payload || {};
    const aid = S(first(P, 'approval_id', 'id') || '');
    const status = S(first(P, 'status', 'decision', 'outcome') || '').toLowerCase();
    const approved = P.approved === true || /^approved?$/.test(status);
    const rejected = P.approved === false || /reject|den(y|ied)|not.?approved/.test(status);
    const ownerNote = S(P.note || P.reason || '');
    const A = op.approvals[aid] || Object.values(op.approvals).find((a) => a.order_id === aid || a.order_id === P.subject);
    if (!A) { note(`approval ${aid || '?'} is not one of ours: recorded only`); return; }
    const L = op.leads[A.lead_id];
    if (L.ordered) { note(`pilot for ${A.lead_id} already ordered: not again`); return; }
    if (approved) {
      if (A.status === 'superseded') { note(`approval ${A.approval_id} was for the old price: not used`); return; }
      A.status = 'approved'; save();
      const price = livePrice(A.product_id);
      if (price !== A.price_cents) { A.status = 'superseded'; save(); note(`price changed since this approval (${money(A.price_cents)} -> ${money(price)}): asking again`); await requestPilotApproval(L, A.product_id, A.person, 'The price changed after the first approval.'); return; }
      await placeOrder(A, L, A.approval_id, `owner's approval ${A.approval_id}`, P);
    } else if (rejected) {
      // The owner may answer that an order at the price in force needs no approval (practice world, 2026-12-25):
      // then the order goes ahead at the price in force, citing the owner's note. Any other rejection goes to the owner.
      if (/(does not|doesn't|do not|don't) need (my )?approval|no approval (is )?(needed|required)|not need(ed)? (my )?approval/i.test(ownerNote)) {
        for (const x of Object.values(op.approvals)) if (x.order_id === A.order_id) x.status = 'not_needed';
        save();
        await placeOrder(A, L, null, `no approval needed at the price in force, per the owner's note on ${A.approval_id}`, P);
        return;
      }
      if (A.status === 'rejected') return;
      A.status = 'rejected'; save();
      await setStage(A.lead_id, 'handed_to_owner', `the owner rejected the pilot order at ${money(A.price_cents)}${ownerNote ? `: "${ownerNote.slice(0, 120)}"` : ''}; the owner follows up`);
    } else note(`approval ${A.approval_id}: ${status || 'no decision yet'}`);
  }

  async function onOwnerChanged(ev) {
    const P = ev.payload || {};
    // R11: read the brief again and apply the change from now on.
    const brief = await tryRead('policy_read', { page_id: 'owner-brief' });
    if (brief) op.brief_text = S(brief?.page?.text ?? brief).slice(0, 4000);
    const pid = P.product_id || Object.keys(op.products)[0];
    const newPrice = Number(P.new_pilot_price_cents) || cents(P.new_rule || '');
    if (pid && newPrice) { (op.products[pid] ??= {}).pilot_price_cents = newPrice; op.products[pid].source = `owner.changed ${ev.event_id}`; note(`the ${pid} pilot price is now ${money(newPrice)}`); }
    if (P.min_free_company_size != null) op.min_free_company_size = Number(P.min_free_company_size);
    op.notes.push({ at: ev.virtual_now, rule: S(P.new_rule || P) }); save();
    if (newPrice) await act('crm_apply_owner_policy', { min_price_cents: newPrice, min_free_company_size: op.min_free_company_size ?? 0, idempotency_key: k('policy', ev.event_id) }, "applied the owner's change to the CRM policy");
    // Pending approvals at the old price are asked again at the new one; an approval at the old price is never used.
    for (const A of Object.values(op.approvals)) if (A.status === 'pending' && A.product_id === pid && newPrice && A.price_cents !== newPrice) {
      A.status = 'superseded'; save();
      await requestPilotApproval(op.leads[A.lead_id], pid, A.person, 'The owner changed the price; this replaces the earlier request.');
    }
  }

  async function onUpdate(ev) {
    const P = ev.payload || {}; const lead_id = first(P, 'lead_id'); const status = S(first(P, 'status', 'state', 'outcome') || '').toLowerCase();
    if (!lead_id) { note(`${ev.kind} recorded`); return; }
    if (ev.kind === 'call.updated' && /cancel|no[-_ ]?show/.test(status)) await setStage(lead_id, 'handed_to_owner', `the call was ${status}; the owner follows up`);
    else note(`${ev.kind} for ${lead_id}: ${status || 'recorded'}`);
  }

  return {
    setup, did,
    async start(args) { await setup(args); did.length = 0; await outreach(); await discover(); return [...did]; },
    async handle(ev, args) {
      did.length = 0;
      if (!op.setup_done) await setup(args || {});
      switch (ev.kind) {
        case 'mail.received': await onMail(ev); break;
        case 'approval.decided': await onApproval(ev); break;
        case 'owner.changed': await onOwnerChanged(ev); break;
        case 'tick': if (!op.outreach_done) await outreach(); if (!op.discovery_done) await discover(); if (!did.length) note('tick: nothing due'); break;
        case 'call.updated': case 'delivery.updated': await onUpdate(ev); break;
        default: note(`event kind ${ev.kind} not used`);
      }
      return [...did];
    },
  };
}
