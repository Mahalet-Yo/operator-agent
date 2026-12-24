// Delivery channels named in product entries. Ours.
//  - factory_contract_v1: the Week 2 harness's front door (submit_order, order_status).
//    In the sales week a mock that keeps the contract runs in the sandbox; FACTORY_URL points at a real front door.
//  - owner_manual: the order becomes an approvals-queue item for the owner to fulfil by hand.
import path from 'node:path';
import { readJson, writeJsonAtomic } from '../util.js';
import { ServiceDown } from './sandbox.js';

// Required fields of submit_order in Factory contract v1 (Week 2 src/frontdoor.js line 12).
export const SUBMIT_REQUIRED = ['order_id', 'run_id', 'kind', 'client_name', 'request_text', 'world', 'virtual_now'];

export class MockFactory {
  constructor(dir, faults = {}) { this.file = path.join(dir, 'factory.json'); this.data = readJson(this.file, { orders: {}, calls: [] }); this.faults = faults; }
  save() { writeJsonAtomic(this.file, this.data); }
  down(at) { return (this.faults.factory_down || []).some(([a, b]) => at >= a && at < b); }
  async call(tool, args, at) {
    this.data.calls.push({ tool, order_id: args.order_id, at }); this.save();
    if (this.down(at)) throw new ServiceDown('factory');
    if (tool === 'describe') return { contract: 'factory/v1', tools: ['describe', 'submit_order', 'order_status', 'deliver'] };
    if (tool === 'submit_order') {
      const missing = SUBMIT_REQUIRED.filter((k) => args[k] === undefined || args[k] === '');
      if (missing.length) return { error: `missing ${missing.join(', ')}` };
      if (this.data.orders[args.order_id]) return { order_id: args.order_id, state: this.data.orders[args.order_id].state, duplicate: true };
      // Unlike the real front door, the mock counts every distinct order id as a new order, so a retry under a fresh id shows up as a duplicate pilot.
      this.data.orders[args.order_id] = { ...args, state: 'accepted', accepted_at: at };
      this.save();
      // Fault (interim scenario pilot-ordered-twice): the nth orders are accepted, but the confirmation is late,
      // as when r9's 10 s wait ran out. The caller sees an outage; the factory already holds the order.
      if ((this.faults.factory_slow_ack || []).includes(this.orderCount())) { this.data.orders[args.order_id].slow_ack = true; this.save(); throw new ServiceDown('factory (no confirmation within 10 s)'); }
      return { order_id: args.order_id, state: 'accepted' };
    }
    if (tool === 'order_status') {
      const o = this.data.orders[args.order_id];
      if (!o) return { error: 'unknown order' };
      const days = (at - o.accepted_at) / 1440;
      const fail = /fail-build/.test(o.request_text);
      o.state = days < 1 ? 'accepted' : days < 2 ? 'analysing' : days < 3 ? 'building' : fail ? 'failed' : 'live';
      this.save();
      return { order_id: o.order_id, state: o.state };
    }
    return { error: `unknown tool ${tool}` };
  }
  lookup(orderId) { const o = this.data.orders[orderId]; return o ? { found: true, result: { order_id: orderId, state: o.state } } : { found: false }; }
  orderCount() { return Object.keys(this.data.orders).length; }
}

// A minimal MCP JSON-RPC client for a real Factory contract v1 front door (Streamable HTTP, JSON responses).
export class McpFactory {
  constructor(url, token) { this.url = url; this.token = token; this.id = 0; }
  async rpc(method, params) {
    const res = await fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) });
    if (res.status >= 500) throw new ServiceDown('factory');
    const text = await res.text();
    const json = JSON.parse(text.startsWith('event:') || text.startsWith('data:') ? text.split('\n').find((l) => l.startsWith('data:')).slice(5) : text);
    if (json.error) throw new Error(json.error.message);
    return json.result;
  }
  async call(tool, args) {
    const r = await this.rpc('tools/call', { name: tool, arguments: args });
    const t = r?.content?.find((c) => c.type === 'text')?.text;
    return r?.structuredContent || (t ? JSON.parse(t) : r);
  }
  async lookup(orderId) { const r = await this.call('order_status', { order_id: orderId }); return r && !r.error ? { found: true, result: r } : { found: false }; }
}
