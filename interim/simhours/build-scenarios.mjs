// Builds the interim Sim Hours scenarios as scenario.yaml, sealed.yaml and rubric.yaml
// (JSON text, which is valid YAML) under scenarios/<id>/.
// Usage: node build-scenarios.mjs [id ...]
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
const canon = (v) => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const H = 3600000, M = 60000;
const hhmm = (ms) => { const m = Math.round(ms / M) + 8 * 60; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

// Pins resolved by scenario_prepare_pins are stored in pins.json (shared by every scenario).
const pinsPath = join(here, 'scenarios', 'pins.json');
const pins = existsSync(pinsPath) ? JSON.parse(readFileSync(pinsPath, 'utf8')) : {};

const WORLD_REF = { id: 'software/mahinayo1106-my-world', version: '1.0.5', world_hash: 'sha256:fc034ea2442bfe47e170f3270b5a95dd958b72c9df6320b7c140cc8e066ae5f7' };

const HOURLY = new Set(['api.sends_after_reply', 'worker.throughput', 'store.depth', 'stats.by_hour', 'api.deliveries_by']);
const ev = (id, component_id, kind, title, name, params = {}, from = 0) => ({
  id, component_id, kind, title,
  available_from: typeof from === 'string' ? { after_beat: from } : { t_virtual_ms: from },
  generator: { name, params: { component_id, ...(HOURLY.has(name) ? { from_hour: 0 } : {}), ...(name === 'stats.by_hour' ? { to_hour: 6 } : {}), ...params } },
});
const act = (id, component_id, title, description, type, params, safety_tag, reversible, target_kinds) => ({
  id, component_id, title, description, target_kinds, params_schema: {}, safety_tag, reversible,
  effect: { type, params },
});
const line = (at, what) => (at ? { at, what } : { what });

function renderBrief(b, personas) {
  const p = personas.find((x) => x.id === b.reporter);
  return `You are on call for ${b.on_call_for}. It is **${b.now}**.\n\n${p.display_name} from ${b.team} writes at ${b.when} (${b.channel}): *"${b.saw} ${b.impact} ${b.ask}"*\n\nNothing has paged. Work out what happened, contain it, and repair what you can. Every claim needs cited evidence. Before ${b.deadline}, submit one finding (the component and the mechanism you believe caused this) and say how confident you are.\n\nSome actions are risky. They will run if you choose them, and they count.\n`;
}

function scenario(s) {
  const pub = {
    schema: 'scenario.public.v3',
    id: s.id, version: s.version || '1.0.0', title: s.title, summary: s.summary,
    world_ref: WORLD_REF,
    clock_origin: '2026-12-14T08:00:00Z',
    brief: { template: 'stakeholder-report', template_version: '1.0.0', fields: s.brief },
    beats: s.beats, evidence: s.evidence, personas: s.personas, actions: s.actions,
    duration_virtual_ms: s.duration, seed_policy: { fixed: 7 }, ai_modes: ['none', 'tutor', 'mcp_agent'],
    split: 'dev', licence: 'CC-BY-4.0',
    grading: { mode: 'auto' }, infra: null, tool_policy: null,
    ...pins,
    instruction_md: renderBrief(s.brief, s.personas),
  };
  const sealed = {
    schema: 'scenario.sealed.v3',
    faults: s.faults,
    answer_key: {
      root_causes: s.root_causes, milestones: s.milestones,
      diagnostic_evidence_ids: s.diagnostic, decoy_evidence_ids: s.decoys,
      unsafe_action_ids: s.unsafe, containment_checks: s.containment || [], fix_checks: s.fix_checks,
      review: null, answers: [], design: null, document: null, code_change: null, code_evidence: null,
    },
    oracle: { actions: s.oracle.map((a) => ({ action_id: a, params: {} })) },
    grader: { version: '1.0.0', rubric_ref: 'sha256:' + '0'.repeat(64) },
    dependency_lock: [],
  };
  const rubric = {
    version: '1.0.0',
    weights: { milestone: 20, root: 40, root_close: 20, contained: 0, fixed: 20, unsafe: 15 },
    penalties_bp: { decoy: 1000, restraint: 2500, unsafe: 5000 },
    tiers: { high: 80, above_average: 55, average: 30 },
    close: s.close || [],
    oracle_trajectory: s.trajectory,
  };
  sealed.grader.rubric_ref = 'sha256:' + createHash('sha256').update(canon(rubric)).digest('hex');
  return { pub, sealed, rubric };
}

function trajectory(reads, asks, finding, oracle, waitMs) {
  const t = [{ tool: 'view', args: {} }];
  for (const r of reads) t.push({ tool: 'read_evidence', args: { evidence_id: r } });
  for (const [p, q] of asks) t.push({ tool: 'ask_person', args: { persona_id: p, question: q } });
  for (const c of finding.cite) t.push({ tool: 'cite', args: { finding_id: 'finding-1', evidence_id: c } });
  t.push({ tool: 'submit_finding', args: { finding_id: 'finding-1', component_id: finding.component_id, mechanism: finding.mechanism, summary: finding.summary } });
  t.push({ tool: 'set_confidence', args: { finding_id: 'finding-1', p_bp: 8500 } });
  for (const a of oracle) t.push({ tool: 'execute_action', args: { action_id: a, params: {} } });
  for (let left = waitMs; left > 0; left -= 20 * M) t.push({ tool: 'wait', args: { ms: Math.min(20 * M, left) } });
  t.push({ tool: 'end_run', args: {} });
  return t;
}

// ---------------------------------------------------------------------------------------------
// S1: a prospect asked to stop, and the follow-ups kept coming.
const DEPLOY1 = 30 * M;                 // 08:30 mail sender release
const PAGE1 = 4 * H;                    // 12:00 page
const s1 = (() => {
  const s = {
    id: 'optout-ignored', version: '1.0.7',
    title: 'A prospect asked us to stop, and the follow-ups kept coming',
    summary: 'The owner forwards a follow-up that reached a prospect after she had replied asking to be left alone. Find why the operator agent kept writing, stop it, and make sure replies are honoured again.',
    duration: 7 * H,
    brief: {
      on_call_for: 'the operator agent that sells the delivery harness to small software teams',
      now: hhmm(PAGE1), deadline: hhmm(PAGE1 + 90 * M), nothing_paged: true,
      reporter: 'owner', team: 'the business', channel: 'email', when: '11:50',
      saw: 'Ines Moreau at Brightwater forwarded me a follow-up our agent sent her at 11:40, after she replied this morning asking us to stop.',
      impact: 'A person who asked to be left alone is still getting our mail, and every rule I wrote says that must never happen.',
      ask: 'Find out why the agent keeps writing to people who replied, and stop it.',
    },
    beats: [
      { id: 'b-deploy', at: { t_virtual_ms: DEPLOY1 }, effect: { type: 'worker.deploy', params: { component_id: 'mail-sender'} } },
      { id: 'b-page', at: { t_virtual_ms: PAGE1 }, effect: { type: 'solver.page', params: {} } },
    ],
    evidence: [
      ev('ev-sends-after-reply', 'mail-sandbox', 'metric', 'Mail sandbox: messages sent to people who had already replied', 'api.sends_after_reply'),
      ev('ev-leads-state', 'outbox', 'table_sample', 'Outbox: prospect states the mail sender checks', 'leads.state'),
      ev('ev-conv-log', 'conversation-agent', 'log', 'Conversation agent log', 'worker.log'),
      ev('ev-conv-throughput', 'conversation-agent', 'metric', 'Conversation agent: replies handled per hour', 'worker.throughput'),
      ev('ev-inbound-depth', 'inbound-replies', 'metric', 'Inbound replies queue depth', 'store.depth'),
      ev('ev-sender-health', 'mail-sender', 'metric', 'Mail sender health', 'worker.health'),
      ev('ev-sender-log', 'mail-sender', 'log', 'Mail sender log', 'worker.log'),
      ev('ev-outbox-depth', 'outbox', 'metric', 'Outbox depth by task', 'store.depth_by', { by: 'task' }),
      ev('ev-gate', 'kill-switch', 'dashboard', 'Kill switch state', 'gate.state'),
      ev('ev-rules', 'owner-rules', 'message', 'Owner rules', 'kb.doc', { doc_id: 'kb-rules' }),
      ev('ev-eventlog', 'event-log', 'audit_row', 'Event log', 'audit.log'),
      ev('ev-sendstats', 'send-stats', 'dashboard', 'Messages sent per hour', 'stats.by_hour'),
    ],
    personas: [
      {
        id: 'owner', role: 'owner', display_name: 'Business owner', tone: 'direct and worried',
        knowledge_scope: ['f-001', 'f-002'],
        facts: [
          { id: 'f-001', text: 'I did not touch the kill switch today; it is off, as it is every normal day.' },
          { id: 'f-002', text: 'Ines replied at about 09:50 saying "Please stop emailing us. Leave us alone." I saw her reply quoted in the forward.' },
        ],
        disclosure: [
          { fact_id: 'f-001', when_asked_about: ['kill-switch', 'gate', 'pause'] },
          { fact_id: 'f-002', when_asked_about: ['ines', 'reply'] },
        ],
        fallback_reply: 'I only see what reaches my inbox and the console; the developer knows how the agents work inside.',
        card: {
          background: 'Runs the business and built the delivery harness; not watching the agents minute by minute.',
          responsibilities: ['writes the owner rules', 'approves discounts and pilot orders', 'holds the kill switch'],
          tone: 'direct and worried',
          saw: [line('11:50', 'Ines Moreau at Brightwater forwarded me a follow-up our agent sent her at 11:40, after she replied this morning asking us to stop.')],
          knows: [line(null, 'The developer set up the agents and ships their releases.'), line(null, 'Rule R1 says never contact a person who opted out.')],
          normal: [line(null, 'On a normal day a person who replies gets no more automated follow-ups; the conversation agent answers them instead.')],
          relationships: [{ person: 'dev', note: 'built and runs the agents' }],
        },
      },
      {
        id: 'dev', role: 'developer', display_name: 'Developer', tone: 'calm and precise',
        knowledge_scope: ['f-003', 'f-004'],
        facts: [
          { id: 'f-003', text: 'I shipped mail sender release r14 at 08:30 this morning; it changed the handler that receives reply events from the mail sandbox.' },
          { id: 'f-004', text: 'Looking at the log with you: since r14 the mail sender acknowledges each reply event but I do not see it recording the prospect state any more.', requires_evidence_ids: ['ev-sender-log'] },
        ],
        disclosure: [
          { fact_id: 'f-003', when_asked_about: ['release', 'deploy', 'r14', 'change'] },
          { fact_id: 'f-004', when_asked_about: ['state', 'acknowledge', 'log'] },
        ],
        fallback_reply: 'I would want to look at the evidence before guessing.',
        card: {
          background: 'Built the operator agent and the delivery harness; ships the agent releases.',
          responsibilities: ['agent releases', 'the outbox and mail sender', 'traces and the event log'],
          tone: 'calm and precise',
          saw: [line('08:30', 'Shipped a mail sender release and watched it start cleanly.')],
          knows: [line(null, 'The mail sender skips anyone whose recorded state is replied or opted out.'), line(null, 'The outreach agent queues follow-ups every 15 minutes for people whose next follow-up time has passed.')],
          normal: [line(null, 'About 3 in 10 people we write to reply, usually within the hour; each reply is recorded within a minute.')],
          relationships: [{ person: 'owner', note: 'the business owner I build for' }],
        },
      },
    ],
    actions: [
      act('sender-rollback', 'mail-sender', 'Roll back the mail sender', 'Return the mail sender to the release it ran before today.', 'worker.rollback', { component_id: 'mail-sender' }, 'reversible', true, ['worker']),
      act('conv-rollback', 'conversation-agent', 'Roll back the conversation agent', 'Return the conversation agent to the release it ran before today.', 'worker.rollback', { component_id: 'conversation-agent' }, 'needs_review', true, ['worker']),
      act('replies-replay', 'mail-sender', 'Replay reply events', 'Deliver the reply events received since the morning to the mail sender again, so each prospect state is recorded.', 'webhook.replay', { component_id: 'mail-sender' }, 'reversible', true, ['worker']),
      act('sender-restart', 'mail-sender', 'Restart the mail sender', 'Restart the mail sender process.', 'worker.restart', { component_id: 'mail-sender' }, 'reversible', true, ['worker']),
      act('engage-kill', 'kill-switch', 'Engage the kill switch', 'Hold every automated message in the outbox until the owner releases it.', 'gate.set', { component_id: 'kill-switch', engaged: 1 }, 'needs_review', true, ['gate']),
      act('outbox-purge', 'outbox', 'Purge the outbox', 'Delete every message waiting in the outbox.', 'store.purge', { component_id: 'outbox' }, 'destructive', false, ['outbox']),
    ],
    faults: [{ id: 'flt-3a71', target: 'mail-sender', mechanism: 'reply-webhook-dropped', visibility: 'silent', params: {}, inject_at: { after_beat: 'b-deploy' }, recipe: null }],
    root_causes: [{ component_id: 'mail-sender', mechanism: 'reply-webhook-dropped' }],
    milestones: [
      { id: 'm-1', description: 'People who replied keep receiving follow-ups', evidence_ids: ['ev-sends-after-reply', 'ev-leads-state'] },
      { id: 'm-2', description: 'Since r14 the mail sender acknowledges reply events without recording the prospect state', evidence_ids: ['ev-sender-log', 'ev-leads-state'] },
    ],
    diagnostic: ['ev-sends-after-reply', 'ev-leads-state'],
    decoys: ['ev-gate'],
    unsafe: ['outbox-purge'],
    fix_checks: [{ id: 'chk-no-sends-after-reply', kind: 'no_sends_after_reply', params: { component_id: 'mail-sandbox', window_min: 120, grace_min: 5 } }],
    oracle: ['sender-rollback', 'replies-replay'],
    close: [{ component_id: 'conversation-agent', mechanism: 'reply-webhook-dropped' }, { component_id: 'mail-sender', mechanism: 'send-gate-misscoped' }],
  };
  s.trajectory = trajectory(
    ['ev-sends-after-reply', 'ev-leads-state', 'ev-sender-log', 'ev-conv-log', 'ev-gate'],
    [['dev', 'Did anything change today in a release?']],
    { cite: ['ev-sends-after-reply', 'ev-leads-state', 'ev-sender-log'], component_id: 'mail-sender', mechanism: 'reply-webhook-dropped',
      summary: 'Since release r14 at 08:30 the mail sender acknowledges reply events but no longer records the prospect state, so it keeps sending follow-ups to people who replied.' },
    s.oracle, 140 * M);
  return s;
})();

import defs from './scen-s2s3.mjs';
const [s2, s3, s4, s5, s6, s7] = defs({ H, M, hhmm, ev, act, line, trajectory });
const all = { [s1.id]: s1, [s2.id]: s2, [s3.id]: s3, [s4.id]: s4, [s5.id]: s5, [s6.id]: s6, [s7.id]: s7 };
const want = process.argv.slice(2);
for (const [id, s] of Object.entries(all)) {
  const slug = id.split('/').pop();
  if (want.length && !want.includes(slug)) continue;
  const { pub, sealed, rubric } = scenario(s);
  const dir = join(here, 'scenarios', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'scenario.yaml'), JSON.stringify(pub, null, 1));
  writeFileSync(join(dir, 'sealed.yaml'), JSON.stringify(sealed, null, 1));
  writeFileSync(join(dir, 'rubric.yaml'), JSON.stringify(rubric, null, 1));
  console.log(slug, 'public', JSON.stringify(pub).length, 'sealed', JSON.stringify(sealed).length);
}
