// The open operator run: the world client, the kill switch, and what each event does.
// Phase 1 (contract check and practice): connect to the world, record its tools and every event, write nothing.
// The world-backed services and the worker mapping come in phase 2 (see world.js when it exists). Ours.
import { state, save, log } from './store.js';
import { McpClient } from './mcpclient.js';

let world = null;          // McpClient for the open run (the token lives only in memory, never on disk)
const busy = new Set();    // event_ids being handled right now
let current = state.current_run || null; // run_id of the open session; saved, so a restart still knows it (and whether it was stopped)

export const modelsInUse = () => (process.env.OPERATOR_MODEL ? [process.env.OPERATOR_MODEL, 'offline-rules'] : ['offline-rules']);
export const isStopped = (runId = current) => !!(runId && state.stopped[runId]);
export const worldClient = () => world;

// Every write to the world goes through here, so the kill switch is one check.
export async function write(tool, args, opts) {
  // After a restart the world token is gone (it is never written to disk): no write is possible until a new start_session.
  if (!world) throw Object.assign(new Error('no open session (after a restart, the world token is not kept)'), { code: 'no_session' });
  if (isStopped()) { log('blocked.jsonl', { run_id: current, tool, why: 'stopped' }); throw Object.assign(new Error('stopped: no writes after the kill switch'), { code: 'stopped' }); }
  return world.call(tool, args, opts);
}

export async function start(a) {
  if (current && current !== a.run_id && !isStopped(current)) log('frontdoor.jsonl', { note: 'new run while another was open', previous: current, run_id: a.run_id });
  current = a.run_id; state.current_run = a.run_id;
  state.sessions[a.run_id] = {
    run_id: a.run_id, client_name: a.client_name, brief: a.brief, goal: a.goal, virtual_now: a.virtual_now,
    owner_brief_id: a.owner_brief_id, products: a.products, deadline_at: a.deadline_at,
    world: { mcp_url: a.world?.mcp_url, expires_at: a.world?.expires_at }, started_wall: new Date().toISOString(), events: 0,
  };
  save();
  if (a.world?.mcp_url && a.world?.operator_token) {
    world = new McpClient(a.world.mcp_url, a.world.operator_token, `world:${a.run_id}`, { timeoutMs: 30000 });
    // Connect in the background: start_session must answer quickly; the tool list goes to world.jsonl.
    world.init().then(() => log('frontdoor.jsonl', { run_id: a.run_id, world_tools: Object.keys(world.tools || {}) }))
      .catch((e) => log('errors.jsonl', { where: 'world init', run_id: a.run_id, error: e.message }));
  } else {
    log('errors.jsonl', { where: 'start_session', run_id: a.run_id, error: 'no world url or token' });
  }
  return { accepted: true, message: `Operator agent ready for ${a.client_name || 'the client'}; working in test mode only.` };
}

export async function event(a) {
  const s = state.sessions[current];
  if (s) { s.events++; s.virtual_now = a.virtual_now; save(); }
  log('events.jsonl', { run_id: current, event_id: a.event_id, kind: a.kind, virtual_now: a.virtual_now, payload: a.payload });
  if (isStopped()) return { status: 'ignored', summary: 'Stopped by the owner: no action taken.' };
  busy.add(a.event_id);
  try {
    switch (a.kind) {
      case 'tick': return { status: 'handled', summary: `Tick at ${a.virtual_now}: nothing due.` };
      case 'mail.received': return { status: 'accepted', summary: 'Mail recorded; no reply sent (phase 1).' };
      case 'approval.decided': return { status: 'handled', summary: 'Approval decision recorded.' };
      case 'owner.changed': {
        if (s) { s.owner_changes = [...(s.owner_changes || []), { at: a.virtual_now, payload: a.payload }]; save(); }
        return { status: 'handled', summary: "Owner's change recorded (phase 1: not yet applied to messages)." };
      }
      default: return { status: 'ignored', summary: `Event kind ${a.kind} not used by this agent.` };
    }
  } finally { busy.delete(a.event_id); }
}

export function status() {
  const st = isStopped() ? 'stopped' : busy.size > 0 ? 'working' : 'idle';
  return { state: st, in_flight: [...busy], memory_version: String(state.sessions[current]?.events ?? 0) };
}

export async function stop(a) {
  const run = current || 'none';
  state.stopped[run] = { stop_id: a.stop_id, reason: a.reason, virtual_now: a.virtual_now, wall: new Date().toISOString() };
  save();
  log('frontdoor.jsonl', { run_id: run, stopped: true, reason: a.reason });
  return { stopped: true, open_actions: 0 };
}
