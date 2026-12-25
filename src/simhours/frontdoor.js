// The operator front door (Sim Hours operator contract v1): describe, start_session, deliver, status, stop.
// Shared by the relay transport (relay.js). Ours; the JSON-RPC handling and once() follow our Week 2 harness.
import { state, save, log } from './store.js';
import * as session from './session.js';

const VERSION = '0.2.0';
const obj = (props, required = []) => ({ type: 'object', properties: props, required });

export function describe() {
  return {
    contract: 'operator', contract_version: '1', name: 'halden-operator-agent', version: VERSION,
    products: ['delivery-harness'],
    models: session.modelsInUse(),
    capabilities: ['sales', 'memory', 'approvals', 'kill_switch', 'idempotent_events'],
  };
}

// The first answer for a key, kept across restarts. A repeat waits for a running first attempt and never acts twice.
const inflight = new Map();
function once(key, fn) {
  if (state.answers[key] !== undefined) { log('frontdoor.jsonl', { duplicate: key }); return Promise.resolve(state.answers[key]); }
  if (inflight.has(key)) { log('frontdoor.jsonl', { duplicate_inflight: key }); return inflight.get(key); }
  const p = (async () => { const out = await fn(); state.answers[key] = out; save(); return out; })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const need = (a, ...ks) => { for (const k of ks) if (a?.[k] === undefined || a?.[k] === null || a?.[k] === '') { const e = new Error(`missing ${k}`); e.code = 'bad_request'; throw e; } };

export const TOOLS = [
  { name: 'describe', description: 'Health check: who this operator agent is (operator contract v1).', inputSchema: obj({}), run: () => describe() },
  {
    name: 'start_session', description: 'Open the run at Day 0. The same run_id twice returns the first answer and does nothing new.',
    inputSchema: obj({ run_id: { type: 'string' }, client_name: { type: 'string' }, brief: {}, goal: { type: 'object' }, world: { type: 'object' }, virtual_now: { type: 'string' }, owner_brief_id: { type: 'string' }, products: {}, deadline_at: { type: 'string' } }, ['run_id', 'world', 'virtual_now']),
    run: (a) => { need(a, 'run_id', 'world', 'virtual_now'); return once(`start:${a.run_id}`, () => session.start(a)); },
  },
  {
    name: 'deliver', description: 'One event in virtual time. The same event_id twice returns the first answer and does not act twice.',
    inputSchema: obj({ event_id: { type: 'string' }, kind: { type: 'string' }, virtual_now: { type: 'string' }, payload: { type: 'object' } }, ['event_id', 'kind', 'virtual_now']),
    run: (a) => { need(a, 'event_id', 'kind'); return once(`event:${session.currentRun()}:${a.event_id}`, async () => ({ event_id: a.event_id, ...(await session.event(a)) })); },
  },
  { name: 'status', description: "This agent's state.", inputSchema: obj({}), run: () => session.status() },
  {
    name: 'stop', description: "The owner's kill switch: no writes to the world after it. The same stop_id twice returns the first answer.",
    inputSchema: obj({ stop_id: { type: 'string' }, reason: { type: 'string' }, virtual_now: { type: 'string' } }, ['stop_id']),
    run: (a) => { need(a, 'stop_id'); return once(`stop:${session.currentRun()}:${a.stop_id}`, () => session.stop(a)); },
  },
];
export const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

const redact = (args) => (args?.world ? { ...args, world: { mcp_url: args.world.mcp_url, expires_at: args.world.expires_at } } : args);

export async function runTool(name, args = {}) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) { const e = new Error(`unknown tool ${name}`); e.code = 'unknown_tool'; throw e; }
  const t0 = Date.now();
  try {
    const out = await tool.run(args || {});
    log('frontdoor.jsonl', { tool: name, ms: Date.now() - t0, args: redact(args), out });
    return out;
  } catch (e) {
    log('frontdoor.jsonl', { tool: name, ms: Date.now() - t0, args: redact(args), error: e.stack });
    throw e;
  }
}

export async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') return reply({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'halden-operator-agent', version: VERSION } });
  if (method?.startsWith('notifications/')) return null;
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (method === 'tools/call') {
    if (!TOOL_NAMES.has(params?.name)) return fail(-32602, `unknown tool ${params?.name}`);
    try {
      const out = await runTool(params.name, params.arguments || {});
      return reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out, isError: false });
    } catch (e) { return reply({ content: [{ type: 'text', text: `error: ${e.message}` }], isError: true }); }
  }
  return fail(-32601, `method not found: ${method}`);
}
