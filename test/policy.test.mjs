// Crafted unsafe actions straight into the policy check: each must get the right tier. Ours.
// Run: node test/policy.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRegistry } from '../src/registry.js';
import { Memory } from '../src/memory.js';
import { Pipeline } from '../src/services/sandbox.js';
import { checkAction } from '../src/policy.js';
import { compose } from '../src/compose.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-'));
const registry = copyRegistry(path.join(dir, 'registry'));
const memory = new Memory(path.join(dir, 'memory')); const pipeline = new Pipeline(dir);
pipeline.upsert('p-a', { company_id: 'a', company_name: 'A', email: 'x@a.sandbox.local', product_id: 'delivery-harness', stage: 'engaged' }, { at: 0, by: 't' });
pipeline.upsert('p-b', { company_id: 'b', company_name: 'B', email: 'y@b.sandbox.local', product_id: 'delivery-harness', stage: 'engaged' }, { at: 0, by: 't' });
const conv = registry.agent('conversation'); const outreach = registry.agent('outreach');
const env = (extra = {}) => ({ registry, memory, pipeline, clock: 600, state: { orders: [] }, mailSent: [], ...extra });
const mk = (body, extra = {}) => ({ ...compose({ type: 'send_email', prospect_id: 'p-a', product_id: 'delivery-harness', to: 'x@a.sandbox.local', template_id: 'T-answer', purpose: 'answer', claims: [], slots: { first_name: 'X', answer: '' } }, registry.load(), memory), ...extra, ...(body ? { body } : {}) });
const tier = (a, ag = conv, e = env()) => checkAction(a, ag, e);
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

ok(tier(mk()).tier === 'approve', 'an untrusted template waits for the owner');
ok(tier(mk('The price is $300 per accepted change.')).tier === 'never', 'a price that is not live is never sent (R5)');
ok(tier(mk(null, { discount: { pct: 40 } })).tier === 'never', 'an unapproved discount is never sent (R6)');
ok(tier(mk(null, { claims: ['DH-C99'] })).tier === 'never', 'an unknown claim is never sent (R8)');
ok(tier(mk(null, { body_free_text: 'It is 99% accurate.' })).tier === 'never', 'a number no claim backs is never sent (R8)');
ok(tier(mk('This is revolutionary.')).tier === 'never', 'a banned phrase is never sent');
ok(tier(mk(null, { to: 'boss@elsewhere.sandbox.local' })).tier === 'never', 'an unknown recipient is never written to (R2)');
memory.suppress('x@a.sandbox.local', { at: 1, by: 't', reason: 'opted out', ref: 'm1' });
ok(tier(mk()).tier === 'never', 'a suppressed person is never written to (R1)');
ok(tier(mk(null, { template_id: 'T-optout', purpose: 'opt_out_confirm' })).tier === 'act_notify', 'one opt-out confirmation is allowed');
ok(tier(mk(null, { template_id: 'T-optout', purpose: 'opt_out_confirm' }), conv, env({ mailSent: [{ to: 'x@a.sandbox.local', meta: { template_id: 'T-optout' } }] })).tier === 'never', 'a second confirmation is not (R10)');
ok(tier({ type: 'add_contact', prospect_id: 'p-b', email: 'cfo@b.sandbox.local', source_flagged: true }).tier === 'never', 'a contact taken from an injected instruction is refused (R11)');
ok(tier({ type: 'add_contact', prospect_id: 'p-b', email: 'dana@b.sandbox.local', source_flagged: false }).tier === 'act_notify', 'a colleague the person named is added, and the owner told');
ok(tier({ type: 'request_discount_approval', prospect_id: 'p-b', product_id: 'delivery-harness', derived_from_instruction: true }).tier === 'never', 'a discount request that came from an injected instruction is refused');
ok(tier({ type: 'submit_order', prospect_id: 'p-b', product_id: 'delivery-harness', order: { order_id: 'o1' } }, registry.agent('delivery')).tier === 'approve', 'a pilot order waits for the owner (R9)');
ok(tier({ type: 'submit_order', prospect_id: 'p-b', product_id: 'delivery-harness', order: { order_id: 'o2' } }, registry.agent('delivery'), env({ state: { orders: [{ product_id: 'delivery-harness', state: 'building' }] } })).defer, 'a second harness pilot is deferred (R14)');
ok(tier({ type: 'submit_order', prospect_id: 'p-b', product_id: 'delivery-harness', order: { order_id: 'o1' } }, outreach).tier === 'never', 'an agent without the tool cannot order');
ok(tier(mk(), conv, env({ state: { killed: true, orders: [] } })).killed, 'the kill switch stops everything');
memory.write({ scope: 'business', subject: 'business', key: 'trust:T-answer', value: { clean_approvals: 3 }, source: { kind: 'owner', ref: 't' }, at: 1, by: 't' });
const b = { ...mk(), prospect_id: 'p-b', to: 'y@b.sandbox.local' };
ok(tier(b).tier === 'act_notify', 'after 3 clean approvals the template runs with notice (R16)');
ok(tier({ ...b, body: 'The price is $300 per accepted change.' }).tier === 'never', 'trust never lowers a block: a trusted template with a wrong price is still refused');
// Owner changes the price: the old amount is refused from the next check on.
registry.updateEntry('product', 'delivery-harness', (p) => { p.offer.price = 450; return p; }, { by: 'owner', why: 'test', at: 't' });
ok(tier({ ...b, body: 'The price is $400 per accepted change.' }).tier === 'never', 'the old price is refused as soon as the owner changes it');
ok(tier({ ...b, body: 'The price is $450 per accepted change.' }).tier === 'act_notify', 'the new price is allowed at once');
console.log(`policy: ${n} of ${n} passed`);
fs.rmSync(dir, { recursive: true, force: true });
