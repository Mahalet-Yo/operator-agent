// Relay transport for the operator contract: the agent connects out to Sim Hours, so no public address is needed.
// Loop: endpoint_inbox_next -> endpoint_inbox_ack -> handle -> endpoint_reply. The relay key is the authentication.
// Adapted from our Week 2 delivery harness (src/relay.js): same loop, operator tool names. World webhooks (for example
// approval.decided) arrive as items of kind 'webhook' and are handed to deliver, keyed by webhook_id, so the world's
// repeated deliveries of one webhook are handled once.
import { McpClient } from './mcpclient.js';
import { runTool, handleRpc, TOOL_NAMES, describe } from './frontdoor.js';
import { log } from './store.js';

const BASE = (process.env.SIMHOURS_URL || 'https://simhours.10academy.org').replace(/\/$/, '');
const POLLERS = Math.min(Number(process.env.RELAY_POLLERS || 3), 4);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const parse = (x) => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch { return x; } };
const objs = (item) => {
  const out = [];
  const push = (x) => { x = parse(x); if (x && typeof x === 'object' && !out.includes(x)) out.push(x); };
  push(item);
  for (const k of ['payload', 'body', 'request', 'message', 'call', 'data', 'input', 'event', 'params']) push(item?.[k]);
  for (const x of [...out]) for (const k of ['params', 'payload', 'body', 'request', 'data']) push(x?.[k]);
  return out;
};
const pickId = (item, ...keys) => { for (const x of objs(item)) for (const k of keys) if (x[k] !== undefined && x[k] !== null) return String(x[k]); return null; };

function findCall(item) {
  for (const x of objs(item)) {
    const name = [x.tool, x.tool_name, x.name, x.method === 'tools/call' ? x.params?.name : undefined].find((n) => typeof n === 'string' && TOOL_NAMES.has(n));
    if (name) return { name, args: parse(x.arguments ?? x.args ?? x.input ?? x.params?.arguments) || {} };
  }
  return null;
}
const findRpc = (item) => objs(item).find((x) => typeof x.method === 'string' && x.method !== 'tools/call');

export function webhookEvent(item) {
  const body = parse(item.body) || {};
  const event_id = String(item.webhook_id || body.id || body.event_id || item.message_id || '').replace(/\.a\d+$/, '');
  const kind = String(body.type || item.type || 'webhook');
  const payload = parse(body.data) && typeof parse(body.data) === 'object' ? parse(body.data) : body;
  return { event_id: event_id || `webhook-${kind}`, kind, virtual_now: String(body.timestamp || item.sent_at || new Date().toISOString()), payload };
}

async function handle(item) {
  const kind = String(item.kind || item.type || '').toLowerCase();
  if (kind === 'health' || kind === 'probe') return { ok: true, ...describe() };
  if (kind === 'webhook') return runTool('deliver', webhookEvent(item));
  const call = findCall(item);
  if (call) return runTool(call.name, call.args); // idempotency by run_id / event_id / stop_id lives in the tools
  const rpc = findRpc(item);
  if (rpc) { const r = await handleRpc(rpc); return r?.result ?? r?.error ?? {}; }
  const e = new Error(`could not find a tool call in relay item (kind ${kind})`); e.code = 'bad_request'; throw e;
}

let repliers = [], nextReplier = 0;
const replier = () => repliers[nextReplier++ % repliers.length];

async function onItem(item) {
  const relay = replier();
  const mid = pickId(item, 'message_id');
  log('relay.jsonl', { item });
  if (mid) await relay.call('endpoint_inbox_ack', { message_id: mid }, { retries: 3 }).catch((e) => log('relay.jsonl', { ack_error: e.message, message_id: mid }));
  let reply;
  try { reply = { message_id: mid, output: await handle(item) }; }
  catch (e) { reply = { message_id: mid, error: { code: /^[a-z][a-z0-9_]*$/.test(e.code || '') ? e.code : 'internal_error', message: String(e.message).slice(0, 300) } }; log('errors.jsonl', { where: 'relay', message_id: mid, error: e.stack }); }
  if (reply.output !== undefined && (reply.output === null || typeof reply.output !== 'object')) reply.output = { value: reply.output };
  const r = await relay.call('endpoint_reply', reply, { retries: 4 }).catch((e) => ({ error: e.message }));
  log('relay.jsonl', { replied: mid, status: r?.status ?? r?.error, ms_after_sent: item.sent_at ? Date.now() - Date.parse(item.sent_at) : undefined });
}

async function poll(n, key) {
  const relay = new McpClient(`${BASE}/api/mcp/relay`, key, `relay-poll-${n}`, { quiet: true, timeoutMs: 45000 });
  for (;;) {
    let r;
    try { r = await relay.call('endpoint_inbox_next', { wait_s: 20 }, { retries: 2 }); }
    catch (e) { log('relay.jsonl', { poller: n, error: e.message }); await sleep(3000); continue; }
    if (r?.item) onItem(r.item).catch((e) => log('errors.jsonl', { where: 'relay item', error: e.stack }));
  }
}

export function startRelay(key) {
  repliers = Array.from({ length: Number(process.env.RELAY_REPLIERS || 3) }, (_, i) => new McpClient(`${BASE}/api/mcp/relay`, key, `relay-reply-${i}`, { quiet: true, timeoutMs: 15000 }));
  console.log(`relay: connecting to ${BASE}/api/mcp/relay with ${POLLERS} pollers and ${repliers.length} reply sessions`);
  Promise.all(repliers.map((c) => c.init())).then(() => console.log(`relay: connected (tools: ${Object.keys(repliers[0].tools || {}).join(', ')})`)).catch((e) => console.log(`relay: connect failed, retrying (${e.message})`));
  for (let i = 0; i < POLLERS; i++) poll(i, key);
}
