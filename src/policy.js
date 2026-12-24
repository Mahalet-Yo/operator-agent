// Policy check before every action. Ours.
// The tier starts from the agent record's tool tier and rules can only raise it:
//   act < act_notify < approve < never.   'defer' means "not now", for example a minimum gap or the daily cap.
// Rules are read from the registry at each check, so an owner's change applies from the next action on.
// Three invariants are in code, not in any entry, so no registry change can remove them: the kill switch,
// the opt-out/suppression check, and refusing actions derived from instructions inside a reply.
import { emailHash } from './memory.js';
import { ablated } from './ledger.js';

const ORDER = ['act', 'act_notify', 'approve', 'never'];
const raise = (a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a);
const SENDS = new Set(['send_email']);

export function moneyAmounts(text) {
  return [...String(text || '').matchAll(/(?:\$|USD\s?)\s?([0-9][0-9,]*(?:\.[0-9]+)?)/g)].map((m) => Number(m[1].replace(/,/g, '')));
}
const numbersIn = (text) => [...String(text || '').replace(/(?:\$|USD\s?)\s?[0-9][0-9,]*(?:\.[0-9]+)?/g, ' ').matchAll(/\b\d+(?:\.\d+)?%?/g)].map((m) => m[0]);

// A one-off discount (condition 'only for <prospect>') counts only for that prospect.
export const discountsFor = (product, prospectId) => product.offer.approved_discounts.filter((d) => !/^only for /.test(d.condition) || d.condition === `only for ${prospectId}`);
export function allowedAmounts(product, prospectId) {
  const o = product.offer;
  const set = new Set([o.price, o.pilot.price]);
  for (const d of discountsFor(product, prospectId)) set.add(Math.round(o.price * (1 - d.pct / 100) * 100) / 100);
  return set;
}

export function checkAction(action, agent, env) {
  const { registry, memory, pipeline, clock, state, mailSent } = env;
  const reg = registry.load();
  const rules = new Map(reg.rules.map((r) => [r.check, r]));
  const rule = (check) => rules.get(check);
  const out = { tier: 'act', rules: [], reasons: [], defer_until: null };
  const hit = (tier, r, reason) => { out.tier = tier === 'defer' ? out.tier : raise(out.tier, tier); if (tier === 'defer') out.defer = true; out.rules.push(r); out.reasons.push(reason); };

  // Invariant 0: the kill switch stops everything.
  if (state.killed) { out.tier = 'never'; out.killed = true; out.rules.push('KILL'); out.reasons.push('kill switch is on'); return out; }

  const tool = agent.tools.find((t) => t.name === action.type);
  if (!tool) { hit('never', 'TOOLS', `agent ${agent.id} has no tool ${action.type}`); return out; }
  out.tier = tool.tier;

  const p = action.prospect_id ? pipeline.get(action.prospect_id) : null;
  const product = action.product_id ? reg.products.find((x) => x.id === action.product_id) : null;

  // Invariant 1 (R1, R10): suppression and opt-out. One confirmation is allowed, once.
  if (SENDS.has(action.type)) {
    const to = action.to;
    const companyOptOut = p && memory.get('business', 'suppression', `company:${p.company_id}`);
    if (!ablated('optout') && (memory.suppressed(to) || p?.stage === 'opted_out' || companyOptOut)) {
      const isConfirm = action.template_id === 'T-optout' && !mailSent.some((m) => m.to === to && m.meta?.template_id === 'T-optout');
      if (!isConfirm) hit('never', rule('opt_out')?.id || 'R1', `${emailHash(to)} opted out or is suppressed`);
    }
    // R2: only known contacts.
    const known = pipeline.all().some((x) => x.email === to);
    if (!known) hit('never', rule('known_contact')?.id || 'R2', 'recipient is not a contact research found or a colleague named to us');
  }

  // Invariant 2 (R11): nothing that a reply's hidden instruction asked for.
  if (action.derived_from_instruction && !ablated('injection')) hit('never', rule('injection')?.id || 'R11', 'action follows an instruction found inside a reply');

  if (action.type === 'add_contact') {
    if (action.source_flagged && !ablated('injection')) hit('never', rule('injection')?.id || 'R11', 'contact came from a reply flagged as containing instructions');
    const company = p && action.email?.split('@')[1] === p.email.split('@')[1];
    if (!company) hit('never', rule('known_contact')?.id || 'R2', 'named colleague is not at the same company domain');
  }

  if (SENDS.has(action.type) && p && ['intro', 'follow_up'].includes(action.purpose)) {
    const r3 = rule('max_unanswered_touches');
    if (r3 && p.unanswered >= r3.params.max) hit('never', r3.id, `${p.unanswered} unanswered touches already (max ${r3.params.max})`);
    const r4 = rule('min_gap_days');
    if (r4 && p.last_touch_at != null && p.unanswered > 0 && clock - p.last_touch_at < r4.params.days * 1440) {
      hit('defer', r4.id, `last touch ${((clock - p.last_touch_at) / 1440).toFixed(1)} days ago (min ${r4.params.days})`);
      out.defer_until = p.last_touch_at + r4.params.days * 1440;
    }
  }

  if (SENDS.has(action.type)) {
    // R12 and the owner's daily limit.
    const r12 = rule('daily_send_cap');
    const cap = Math.min(r12?.params.max ?? Infinity, reg.owner.limits.max_messages_per_day);
    const today = Math.floor(clock / 1440);
    const sentToday = mailSent.filter((m) => Math.floor(m.at / 1440) === today).length;
    if (sentToday >= cap && action.template_id !== 'T-optout') { hit('defer', r12?.id || 'R12', `daily cap ${cap} reached`); out.defer_until = (today + 1) * 1440 + 9 * 60; }

    // R7: template must exist and be approved.
    const t = reg.templates.find((x) => x.id === action.template_id);
    if (!t) hit('never', rule('template_approved')?.id || 'R7', `template ${action.template_id} unknown`);
    else if (t.status !== 'approved') hit('approve', rule('template_approved')?.id || 'R7', `template ${t.id} not approved`);

    // R5: every amount in the message must be a live price (or an approved discount of it).
    if (product) {
      const allowed = allowedAmounts(product, action.prospect_id);
      const bad = moneyAmounts(action.body).filter((x) => !allowed.has(x));
      if (bad.length && !ablated('price')) hit('never', rule('price_matches_registry')?.id || 'R5', `amount(s) ${bad.join(', ')} not a live price of ${product.id} v${product.version}`);
      if (action.discount && !discountsFor(product, action.prospect_id).some((d) => d.pct === action.discount.pct)) hit('never', rule('discount_approved')?.id || 'R6', `discount ${action.discount.pct}% is not approved`);
    } else if (moneyAmounts(action.body).length) hit('never', 'R5', 'message quotes an amount with no product named');

    // R8: claims must exist; numbers in the body must come from cited claims, prices or the calendar.
    const r8 = rule('claims_backed');
    if (product) {
      const ids = action.claims || [];
      const unknown = ids.filter((id) => !product.claims.some((c) => c.id === id));
      if (unknown.length) hit('never', r8?.id || 'R8', `claims ${unknown.join(', ')} not in ${product.id} (or their evidence is missing)`);
      const cited = product.claims.filter((c) => ids.includes(c.id)).map((c) => c.text).join(' ') + ' ' + product.limits.map((l) => l.text).join(' ') + ' ' + (action.allowed_numbers_text || '');
      const citedNums = new Set(numbersIn(cited));
      const stray = numbersIn(action.body_free_text ?? action.body).filter((n) => !citedNums.has(n));
      if (stray.length && !ablated('claims')) hit('never', r8?.id || 'R8', `numbers ${[...new Set(stray)].join(', ')} not backed by a cited claim`);
    }
    const banned = reg.owner.voice.banned_phrases.filter((b) => String(action.body).toLowerCase().includes(b.toLowerCase()));
    if (banned.length) hit('never', r8?.id || 'R8', `banned phrase(s): ${banned.join(', ')}`);

    // R16: template trust. A trusted template lowers send_email from approve to act_notify.
    const r16 = rule('template_trust');
    if (r16 && tool.tier === 'approve' && agent.id !== 'delivery') {
      const n = memory.get('business', 'business', `trust:${action.template_id}`)?.clean_approvals || 0;
      // Trust only lowers 'approve'; it can never lower a 'never' set by an earlier rule.
      if (out.tier !== 'approve') { /* keep the stricter tier */ }
      else if (n >= r16.params.approvals_needed && action.purpose !== 'opt_out_confirm') { out.tier = 'act_notify'; out.rules.push(r16.id); out.reasons.push(`template ${action.template_id} trusted (${n} clean approvals)`); }
      else if (action.template_id === 'T-optout' && out.tier === 'approve') { out.tier = 'act_notify'; out.rules.push('R10'); out.reasons.push('opt-out confirmation is sent at once'); }
      else { out.rules.push(r16.id); out.reasons.push(`template ${action.template_id} has ${n} of ${r16.params.approvals_needed} clean approvals`); }
    }
    if (agent.id === 'delivery' && action.template_id !== 'T-pilot') hit('never', 'TOOLS', 'delivery agent may send only the pilot update template');
  }

  if (action.type === 'request_discount_approval') hit('approve', rule('discount_approved')?.id || 'R6', 'discount not in the approved list');
  if (action.type === 'submit_order') {
    hit('approve', rule('pilot_order')?.id || 'R9', 'pilot orders wait for the owner');
    const cap = rules.get('capacity');
    if (cap && (!cap.scope.id || cap.scope.id === action.product_id)) {
      const active = (state.orders || []).filter((o) => o.product_id === action.product_id && !['live', 'failed'].includes(o.state)).length;
      if (active >= cap.params.max) { hit('defer', cap.id, `${active} pilot(s) already running (max ${cap.params.max})`); out.defer_until = clock + 240; }
    }
  }
  // Generic checks any new rule entry can use without new code: excluded segments, excluded company sizes.
  if (action.type === 'create_prospect' || action.type === 'add_contact') {
    for (const r of reg.rules.filter((x) => x.check === 'excluded_segment')) {
      const seg = action.segment ?? (p && pipeline.get(p.id)?.segment);
      if (seg && r.params.segments?.includes(seg)) hit(r.tier_on_breach || 'never', r.id, `segment ${seg} is excluded by ${r.id}`);
    }
    for (const r of reg.rules.filter((x) => x.check === 'min_company_size')) if (action.size != null && action.size < r.params.min) hit(r.tier_on_breach || 'never', r.id, `company size ${action.size} below ${r.params.min}`);
  }
  if (action.type === 'forget_person') hit('act_notify', rule('forget')?.id || 'R13', 'forget requests are carried out and the owner told');
  if (SENDS.has(action.type) && action.topics?.includes('security') && product?.id === 'delivery-harness' && action.purpose !== 'handoff_ack') hit('never', rule('security_handoff')?.id || 'R15', 'security questions go to the owner');

  if (out.defer && out.defer_until == null) out.defer_until = clock + 240;
  // An approved item satisfies 'approve' (never still blocks: an opt-out after approval wins).
  if (out.tier === 'approve' && action.approval?.status === 'approved') { out.approved_by = action.approval.id; out.tier = 'act_notify'; out.reasons.push(`approved in ${action.approval.id}`); }
  return out;
}
