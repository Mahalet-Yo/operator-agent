// World webhooks over the relay: the practice world sent approval.decided as relay items of kind 'webhook', twice under
// one webhook_id (message ids ...evt_1.a1 and ...evt_1.a2). They must reach deliver as one event, handled once. Ours.
// Run: node test/relay-webhook.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webhook-'));
process.env.SIMHOURS_DIR = dir;
let n = 0; const ok = () => n++;
try {
  const { webhookEvent } = await import('../src/simhours/relay.js');
  const { runTool } = await import('../src/simhours/frontdoor.js');
  // The item as the world sent it on 2026-12-25 (runs/simhours/relay.jsonl), run id shortened.
  const item = (a) => ({ message_id: `msg_run_evt_1.a${a}`, run_id: 'r1', kind: 'webhook', sent_at: '2026-12-25T13:11:25.372000+00:00', delivery: 1, type: 'approval.decided', webhook_id: 'msg_run_evt_1', target: 'webhook_url', body: { data: { by: 'p_owner', note: 'Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.', amount: 400000, subject: 'pilot-p1-product-a', approved: false, decision: 'rejected', approval_id: 'ap_1' }, type: 'approval.decided', timestamp: '2026-12-25T13:11:25Z' } });
  const ev = webhookEvent(item(1));
  assert.equal(ev.event_id, 'msg_run_evt_1'); assert.equal(ev.kind, 'approval.decided'); assert.equal(ev.virtual_now, '2026-12-25T13:11:25Z'); ok();
  assert.equal(ev.payload.approval_id, 'ap_1'); assert.equal(ev.payload.decision, 'rejected'); ok();
  assert.equal(webhookEvent(item(2)).event_id, ev.event_id, 'both deliveries carry one event id'); ok();
  assert.equal(webhookEvent({ message_id: 'm.a3', kind: 'webhook', body: '{"type":"call.updated","data":{"lead_id":"p1"}}' }).kind, 'call.updated', 'a JSON-string body is read'); ok();
  // Through the front door: the repeat gets the first answer.
  await runTool('start_session', { run_id: 'r1', virtual_now: '2026-12-25T09:00:00Z', world: {} });
  const first = await runTool('deliver', webhookEvent(item(1)));
  const again = await runTool('deliver', webhookEvent(item(2)));
  assert.equal(first.status, 'handled'); assert.deepEqual(again, first, 'handled once'); ok();
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`relay-webhook: ${n} of ${n} passed`);
process.exit(0);
