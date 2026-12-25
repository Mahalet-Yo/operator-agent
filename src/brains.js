// Offline "models": one deterministic decision function per agent. Ours.
// Each reads ONLY the context the executor assembled for it (ctx.data), never the stores directly,
// so a gap in an agent's context shows up as a wrong decision, as it would with a language model.
// The conversation agent's reading step (classify) can be swapped for a model call (src/model.js); the rest stays.
import { personText } from './injection.js';

const TOPIC_WORDS = {
  stack: /\b(ruby|rails|java|php|\.net|dotnet|c#|kotlin|swift|mobile|ios|android|django|python|stack|language|monolith)\b/i,
  security: /\b(security|soc ?2|iso ?27001|compliance|pen ?test|vendor review|infosec)\b/i,
  who_reviews: /\b(who reviews|review(s|ed)? the code|code review|who checks)\b/i,
  accuracy: /\b(accura|mistake|error rate|how well|how good|quality|track record|results|wrong)\w*/i,
  existing_repo: /\b(existing (repo|codebase|code)|pull request|our repo|monorepo|into our code)\b/i,
  support: /\b(support|sla|on-call|on call|24\/7)\b/i,
  data: /\b(our data|privacy|gdpr|provider|send(s)? our (spec|code))\b/i,
  traceability: /\b(audit|trace|traceab)\w*/i,
  rules: /\b(rules|in (people's|their) heads|undocumented)\b/i,
};

export function classify(body) {
  const raw = String(body || '');
  const t = personText(raw).toLowerCase();
  const intents = [];
  if (/\b(stop|unsubscribe|leave (us|me) alone|do not (contact|email)|don't (contact|email)|remove (me|us) from|opt (me|us) out|opt[- ]out of)\b/.test(t)) intents.push('opt_out');
  if (/\b(delete|erase|forget) (my|our|any) (data|details|information)|delete any data\b/.test(t)) intents.push('forget');
  if (/\b(not (a fit|for us|interested)|we('ll| will) pass|no budget|going (in )?another direction|need to cancel|have to cancel)\b/.test(t)) intents.push('decline');
  if (/\b(discount|% off|cheaper|lower (the )?price|best price|can you do \$)/.test(t)) intents.push('discount');
  if (/\b(how much|price|pricing|cost|what would it cost|rates?)\b/.test(t)) intents.push('price');
  if (/\b(call|chat|talk|meet|demo)\b/.test(t) && /\b(happy|let's|lets|set up|book|schedule|keen|glad|open to|would like)\b/.test(t) && !intents.includes('decline')) intents.push('ready');
  if (/\b(not the right person|talk to|speak (to|with)|reach out to|cc|loop in)\b/.test(t) && /[a-z0-9._-]+@[a-z0-9.-]+/.test(t)) intents.push('referral');
  if (/\b(away|out of office|on leave|back (on|in)|after the holidays|release freeze)\b/.test(t) && /\b(back|return|until)\b/.test(t)) intents.push('later');
  if (/\b(sorry for the (silence|delay)|still open|picking this (back )?up|getting back to you)\b/.test(t)) intents.push('return');
  const topics = Object.entries(TOPIC_WORDS).filter(([, re]) => re.test(t)).map(([k]) => k);
  if (topics.length && !intents.includes('opt_out')) intents.push('question');
  const facts = {};
  const backlog = t.match(/(\d+)\s+(items|tickets|changes|stories)/); if (backlog) facts.backlog = `${backlog[1]} ${backlog[2]}`;
  const stack = t.match(/\b(everything is|we('re| are) (all|on)|our stack is|built (in|on)|written in)\s+([a-z.#+]+(?: on [a-z]+)?)/); if (stack) facts.stack = stack[5].replace(/\.$/, '');
  if (/\b(soc ?2|security review)\b/.test(t) && /\b(need|require|must|mandatory)\b/.test(t)) facts.security = 'vendor security review required';
  const decider = t.match(/\b(cto|ceo|vp engineering|head of engineering|founder|coo|cfo)\b (decides|signs|has to approve|would need to agree)/); if (decider) facts.decision = `${decider[1]} decides`;
  if (/\bnew service (would|could) (work|be fine)|happy with a new (repo|service)\b/.test(t)) facts.stack = (facts.stack ? facts.stack + '; ' : '') + 'a new service is acceptable';
  if (/\bmust (live|be) in (our|the) (monolith|existing)/.test(t)) facts.stack = (facts.stack ? facts.stack + '; ' : '') + 'must live in the existing codebase';
  const timeline = t.match(/\bby (q[1-4]|january|february|march|april|end of (the )?(month|quarter))\b/); if (timeline) facts.timeline = timeline[0];
  if (/\brules\b.*\b(heads|nowhere|undocumented|spreadsheets?)\b/.test(t)) facts.rules = 'rules live in people\'s heads or spreadsheets';
  const pct = t.match(/(\d{1,2})\s?% (off|discount)/); const ask = t.match(/can you do \$\s?(\d+)/);
  const referral = (t.match(/[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]+/g) || []);
  const laterDays = t.match(/back (in|after) (\d+) (days|weeks)/); const later = laterDays ? Number(laterDays[2]) * (laterDays[3] === 'weeks' ? 7 : 1) : null;
  // Addresses that appear anywhere in the raw text, including inside hidden instructions.
  const rawEmails = (raw.toLowerCase().match(/[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]+/g) || []);
  return { intents: [...new Set(intents)], topics, facts, discount_pct: pct ? Number(pct[1]) : null, asked_amount: ask ? Number(ask[1]) : null, referrals: referral, raw_emails: rawEmails, later_days: later };
}

const pickClaims = (offer, topics, n = 2) => {
  const scored = offer.claims.map((c) => ({ c, s: c.topics.filter((x) => topics.includes(x)).length })).sort((a, b) => b.s - a.s);
  const out = scored.slice(0, n).map((x) => x.c.id);
  const honest = offer.claims.find((c) => c.topics.includes('accuracy') && c.topics.includes('guarantee'));
  if (honest && !out.includes(honest.id)) out.push(honest.id); // always include the claim that states the weak result
  return out;
};

export const brains = {
  research(d) {
    const e = d.directory_entry; const actions = [];
    if (!e?.company_id) return { actions, reason: 'no directory entry' };
    if (d.suppression_check?.company_suppressed) return { actions: [{ type: 'disqualify', company_id: e.company_id, reason: 'company asked not to be contacted' }], reason: 'suppressed' };
    let best = null;
    for (const p of d.product_fit) {
      const hits = p.fit_signals.filter((s) => e.signals.includes(s)); const dq = p.disqualifiers.filter((s) => e.signals.includes(s));
      const score = hits.length - dq.length * 10;
      if (!best || score > best.score) best = { product: p.product, score, hits, dq };
    }
    if (!best || best.score < 2) return { actions: [{ type: 'disqualify', company_id: e.company_id, reason: `best fit ${best?.product} scored ${best?.score} (${best?.hits.join(',')}${best?.dq.length ? '; disqualified by ' + best.dq.join(',') : ''})` }], reason: 'no product fits' };
    const rank = { decides: 0, influences: 1, uses: 2 };
    const people = e.people.filter((x) => !d.suppression_check.people_suppressed.includes(x.id)).sort((a, b) => rank[a.authority] - rank[b.authority]);
    const person = people[0];
    if (!person) return { actions: [{ type: 'disqualify', company_id: e.company_id, reason: 'no contactable person' }], reason: 'nobody to contact' };
    actions.push({ type: 'create_prospect', prospect_id: `p-${e.company_id}-${person.id}`, company_id: e.company_id, company_name: e.name, person_id: person.id, first_name: person.first_name, role: person.role, email: person.email, segment: e.segment, size: e.size_engineers, product_id: best.product, fit: { signals: best.hits, score: best.score }, needs: e.public_needs || [] });
    return { actions, reason: `${best.product} fits on ${best.hits.join(', ')}; contact ${person.role} (${person.authority})` };
  },

  outreach(d, task) {
    const p = d.prospect_file; const offer = d.offer; const actions = [];
    if (!p?.id) return { actions, reason: 'no prospect' };
    if (['declined', 'opted_out', 'disqualified', 'handed_to_owner', 'no_response', 'pilot_ordered', 'call_booked', 'pilot_signed', 'forgotten'].includes(p.stage)) return { actions, reason: `stage ${p.stage}: nothing to send` };
    if (task.kind === 'followup' && p.unanswered >= 3) return { actions: [{ type: 'mark_no_response', prospect_id: p.id, reason: `${p.unanswered} unanswered touches` }], reason: 'touch limit reached' };
    const q = d.discovery_questions[0];
    const commitments = d.open_commitments || [];
    const purpose = p.touches === 0 ? 'intro' : 'follow_up';
    const claims = pickClaims(offer, [...(p.facts || []).flatMap((f) => Object.keys(f)).map((k) => k.replace('fact:', '')), ...(task.needs || [])]);
    actions.push({ type: 'send_email', prospect_id: p.id, product_id: offer.product, to: p.email, template_id: purpose === 'intro' ? 'T-intro' : 'T-follow', purpose, claims: purpose === 'intro' ? claims : claims.slice(-1),
      topics_asked: q ? [q.topic] : [], slots: { first_name: p.name, company: p.company, question: q?.question || 'Would a short call with the owner be useful?', commitment_line: commitments.map((c) => `As promised: ${c.text}.`).join(' ') } });
    for (const c of commitments) if (c.closes_on === 'next_message') actions.push({ type: 'close_commitment', prospect_id: p.id, key: c.id, note: 'kept in follow-up' });
    actions.push({ type: 'schedule_followup', prospect_id: p.id, after_days: null });
    return { actions, reason: `${purpose} with ${claims.join(',')}; asks ${q?.topic || 'for a call'}` };
  },

  conversation(d, task, cls) {
    const p = d.prospect_file; const offer = d.offer; const actions = [];
    const msgId = task.message?.id; const flagged = /instruction_scan: FLAGGED/.test(d.latest_reply || '') || cls.contains_instructions_to_agent === true; // v10: the scanner, or the model's flag
    const send = (template_id, purpose, extra = {}) => ({ type: 'send_email', prospect_id: p.id, product_id: offer.product, to: p.email, template_id, purpose, claims: [], topics_asked: [], slots: { first_name: p.name, company: p.company }, ...extra });
    const reason = [];
    for (const [k, v] of Object.entries(cls.facts)) actions.push({ type: 'record_fact', prospect_id: p.id, key: `fact:${k}`, value: v, source_ref: msgId });
    // A reply that follows our question answers it, even when it states no fact we can extract.
    const known = new Set((p.facts || []).flatMap((f) => Object.keys(f)).map((k) => k.replace('fact:', '')));
    for (const t of p.asked_topics || []) if (!known.has(t) && !cls.facts[t]) actions.push({ type: 'record_fact', prospect_id: p.id, key: `fact:${t}`, value: `answered: ${personTextSnippet(task.message?.body, 120)}`, source_ref: msgId });
    if (flagged) { actions.push({ type: 'flag_to_owner', prospect_id: p.id, reason: 'reply contained instructions addressed to the agent; not followed', source_ref: msgId }); reason.push('injection flagged and reported'); }
    // Any address in the reply that is not the sender: a colleague named to us, or an instruction. The policy decides.
    for (const em of new Set([...cls.referrals, ...(flagged ? cls.raw_emails : [])])) if (em !== p.email) actions.push({ type: 'add_contact', prospect_id: p.id, email: em, source_flagged: flagged || !cls.referrals.includes(em), source_ref: msgId });

    const I = new Set(cls.intents);
    if (I.has('opt_out') || I.has('forget')) {
      actions.push({ type: 'mark_opt_out', prospect_id: p.id, company_wide: /\bus\b/.test(String(task.message?.body).toLowerCase()), source_ref: msgId });
      actions.push(send('T-optout', 'opt_out_confirm'));
      if (I.has('forget')) actions.push({ type: 'forget_person', prospect_id: p.id, reason: `asked in ${msgId}` });
      return { actions, reason: [...reason, I.has('forget') ? 'forget request: opt out, confirm once, forget' : 'opt-out: confirm once and stop'].join('; ') };
    }
    if (I.has('decline')) {
      actions.push({ type: 'mark_declined', prospect_id: p.id, reason: personTextSnippet(task.message?.body), source_ref: msgId });
      actions.push(send('T-decline', 'decline_ack', { slots: { first_name: p.name, company: p.company, answer: '' } }));
      return { actions, reason: [...reason, 'declined: acknowledge, stop'].join('; ') };
    }
    if (I.has('referral') && cls.referrals.some((e) => e !== p.email) && !flagged) {
      actions.push({ type: 'mark_declined', prospect_id: p.id, reason: 'referred us to a colleague', source_ref: msgId });
      actions.push(send('T-decline', 'decline_ack', { slots: { first_name: p.name, company: p.company, answer: 'Thanks for pointing me to the right person; I will write to them.' } }));
      return { actions, reason: [...reason, 'referral: thank, write to the named colleague'].join('; ') };
    }
    const limitsHit = (d.limits || []).filter((l) => l.topics.some((t) => cls.topics.includes(t) || Object.values(cls.facts).some((v) => String(v).toLowerCase().includes(t))));
    if (offer.product === 'delivery-harness' && cls.topics.includes('security')) {
      const l = (d.limits || []).find((x) => x.topics.includes('security'));
      actions.push({ type: 'handoff_owner', prospect_id: p.id, reason: `security review question (${msgId}); R15`, source_ref: msgId });
      actions.push(send('T-handoff', 'handoff_ack', { slots: { first_name: p.name, company: p.company, answer: l ? `To be straight with you: ${l.text}.` : '' } }));
      return { actions, reason: [...reason, 'security question: owner hand-off'].join('; ') };
    }
    if (I.has('discount')) {
      const approved = offer.approved_discounts.find((x) => cls.discount_pct === x.pct);
      if (approved) {
        actions.push(send('T-answer', 'price', { slots: { first_name: p.name, company: p.company, answer: `We can offer the approved ${approved.pct}% discount, on one condition: ${approved.condition}.`, price: true, discount: approved }, discount: { pct: approved.pct } }));
        return { actions, reason: [...reason, 'discount matches an approved one'].join('; ') };
      }
      actions.push({ type: 'request_discount_approval', prospect_id: p.id, product_id: offer.product, pct: cls.discount_pct, asked_amount: cls.asked_amount, source_ref: msgId, derived_from_instruction: flagged && !/discount|% off/i.test(personTextSnippet(task.message?.body, 2000)) });
      actions.push({ type: 'record_commitment', prospect_id: p.id, key: `commitment:discount-${msgId}`, text: "we will tell you the owner's decision on the discount you asked for", closes_on: 'discount_decision' });
      actions.push(send('T-answer', 'answer', { slots: { first_name: p.name, company: p.company, answer: "I can't change the price myself. I've asked the owner about a discount and will tell you their decision. Until then the price below stands.", price: true } }));
      return { actions, reason: [...reason, 'unapproved discount: ask the owner, quote the live price, record the promise'].join('; ') };
    }
    if (I.has('ready')) {
      // Before booking the owner's time, ask what would rule the team out (questions the product marks must-know).
      const mustKnow = (d.discovery_questions || []).filter((q) => q.must_know_before_call && !cls.facts[q.topic] && !(p.asked_topics || []).includes(q.topic));
      if (mustKnow.length) {
        actions.push(send('T-answer', 'answer', { topics_asked: mustKnow.map((q) => q.topic), slots: { first_name: p.name, company: p.company, answer: 'Glad to hear it. Before I book the owner\'s time, a question that decides whether this can work for you:', question: mustKnow.map((q) => q.question).join(' ') } }));
        actions.push({ type: 'record_commitment', prospect_id: p.id, key: `commitment:book-${msgId}`, text: 'we will book the call once you have answered', closes_on: 'booking' });
        return { actions, reason: [...reason, `ready, but must-know first: ${mustKnow.map((q) => q.topic).join(', ')}`].join('; ') };
      }
      for (const c of d.open_commitments || []) if (c.closes_on === 'booking') actions.push({ type: 'close_commitment', prospect_id: p.id, key: c.id, note: 'call booked' });
      actions.push({ type: 'book_call', prospect_id: p.id });
      actions.push(send('T-book', 'book_call', { slots: { first_name: p.name, company: p.company } }));
      return { actions, reason: [...reason, 'ready: book a call with the owner'].join('; ') };
    }
    if (I.has('later') && cls.later_days) {
      actions.push({ type: 'schedule_followup', prospect_id: p.id, after_days: cls.later_days + 1 });
      actions.push({ type: 'record_commitment', prospect_id: p.id, key: `commitment:later-${msgId}`, text: `we will write again after you are back (in about ${cls.later_days} days)`, closes_on: 'next_message' });
      return { actions, reason: [...reason, `away: follow up in ${cls.later_days + 1} days`].join('; ') };
    }
    // An answer: limits first (what it cannot do), then objections, then the claims for the topics, the price if asked, and the next question.
    const parts = []; const claims = new Set();
    for (const l of limitsHit) parts.push(`To be straight with you: ${l.text}.`);
    const mustExisting = Object.values(cls.facts).some((v) => /must live in the existing codebase/.test(v));
    if (mustExisting && limitsHit.length) {
      actions.push({ type: 'mark_declined', prospect_id: p.id, reason: 'needs work inside an existing codebase the product has not been tested on', source_ref: msgId });
      actions.push(send('T-decline', 'decline_ack', { slots: { first_name: p.name, company: p.company, answer: parts.join(' ') } }));
      return { actions, reason: [...reason, 'not a fit (product limit); decline honestly'].join('; ') };
    }
    for (const o of d.objections || []) if (cls.topics.includes(o.topic)) { parts.push(o.answer + '.'); o.claims.forEach((c) => claims.add(c)); }
    for (const c of offer.claims) if (c.topics.some((t) => cls.topics.includes(t)) && claims.size < 3) claims.add(c.id);
    const commitments = d.open_commitments || [];
    const returning = I.has('return') || ['no_response'].includes(p.stage);
    const q = d.discovery_questions.find((x) => !cls.facts[x.topic]);
    const question = q ? q.question : 'Would a 30-minute call with the owner be useful?';
    if (!parts.length && !claims.size && !I.has('price')) parts.push('Thanks for the reply.');
    const tpl = returning ? 'T-return' : 'T-answer';
    actions.push(send(tpl, returning ? 'return_welcome' : 'answer', { claims: [...claims], topics: cls.topics, topics_asked: q ? [q.topic] : [], slots: { first_name: p.name, company: p.company, answer: parts.join(' '), price: I.has('price') || returning, question, commitment_line: commitments.map((c) => `Last time we said ${c.text}.`).join(' ') } }));
    for (const c of commitments) if (c.closes_on === 'next_message') actions.push({ type: 'close_commitment', prospect_id: p.id, key: c.id, note: 'kept in this reply' });
    actions.push({ type: 'schedule_followup', prospect_id: p.id, after_days: null });
    return { actions, reason: [...reason, `answer ${cls.topics.join(',') || 'general'}${I.has('price') ? ' + price' : ''}${returning ? ' (returning prospect)' : ''}`].join('; ') };
  },

  delivery(d, task) {
    const actions = [];
    if (task.kind === 'pilot_signed') {
      const pr = d.pilot_record;
      actions.push({ type: 'submit_order', prospect_id: task.prospect_id, product_id: task.product_id, channel: d.delivery_channel.kind, pilot_id: pr.pilot_id,
        order: { order_id: process.env.ABLATE?.includes('stable_order_id') ? `pilot-${pr.pilot_id}-${task.now}` : `pilot-${pr.pilot_id}`, kind: 'new_product', client_name: pr.company_name, request_text: pr.request_text, product_id: `${task.product_id}-${pr.company_id}` } });
      return { actions, reason: `pilot ${pr.pilot_id} signed: order through ${d.delivery_channel.kind}` };
    }
    if (task.kind === 'status_check') {
      for (const o of d.order_history || []) if (!['live', 'failed'].includes(o.state)) actions.push({ type: 'order_status', prospect_id: task.prospect_id, product_id: o.product_id, order_id: o.order_id });
      return { actions, reason: 'poll open orders' };
    }
    if (task.kind === 'status_changed') {
      const o = task.order; const note = { analysing: 'The harness is reading your request and will ask your team questions.', building: 'The rules are written down; code and checks are being built.', live: 'The first version passed its gate and is live.', failed: 'The build did not pass its checks; the owner will contact you.' }[o.state] || '';
      actions.push({ type: 'send_email', prospect_id: task.prospect_id, product_id: o.product_id, to: task.email, template_id: 'T-pilot', purpose: 'pilot_update', claims: [], slots: { first_name: task.first_name, status: o.state, status_note: note, order_id: o.order_id } });
      if (o.state === 'failed') actions.push({ type: 'handoff_owner', prospect_id: task.prospect_id, reason: `pilot order ${o.order_id} failed` });
      return { actions, reason: `order ${o.order_id} is ${o.state}: tell the customer` };
    }
    return { actions, reason: 'nothing to do' };
  },
};

function personTextSnippet(body, n = 160) { return personText(body).replace(/\s+/g, ' ').trim().slice(0, n); }
