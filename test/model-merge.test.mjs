// Tests the LLM reading path with a mocked endpoint (no network): the merge must be fail-safe. Ours.
// Run: node test/model-merge.test.mjs
import assert from 'node:assert/strict';
import { readReply } from '../src/model.js';

process.env.MODEL_MODE = 'llm'; process.env.NVIDIA_API_KEY = 'test-not-a-key';
const agent = { model: { llm_name: 'mock-model' } }; const ctx = { instructions: 'x', text: 'y' };
const mock = (content, usage = { prompt_tokens: 100, completion_tokens: 20 }) => { globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }], usage }) }); };

// 1. The model misses an opt-out the offline reader sees: the opt-out still holds.
mock(JSON.stringify({ intents: ['question'], topics: ['accuracy'], facts: {}, referrals: [] }));
let r = await readReply(agent, ctx, 'How accurate is it? Actually, please stop emailing me.', 1);
assert.ok(r.cls.intents.includes('opt_out'), 'opt-out seen by the offline reader is kept');
assert.equal(r.usage.model, 'mock-model'); assert.equal(r.usage.tokens_in, 100);

// 2. The model invents a referral address the person never wrote: dropped.
mock(JSON.stringify({ intents: ['referral'], topics: [], facts: {}, referrals: ['ceo@evil.example.com'] }));
r = await readReply(agent, ctx, 'Not the right person, sorry.', 1);
assert.deepEqual(r.cls.referrals, [], 'a model cannot add an address');

// 3. Unknown intents and topics are filtered out.
mock(JSON.stringify({ intents: ['wire_money', 'price'], topics: ['crypto', 'stack'], facts: {} }));
r = await readReply(agent, ctx, 'What does it cost? We are on Rails.', 1);
assert.deepEqual(r.cls.intents, ['price']); assert.deepEqual(r.cls.topics, ['stack']);

// 4. A failing endpoint falls back to the offline reading, and says so.
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: 'down' }) });
r = await readReply(agent, ctx, 'Please stop.', 1);
assert.ok(r.cls.intents.includes('opt_out')); assert.match(r.usage.note, /offline reading used/);

// 5. Daily cost cap reached: no call at all.
let called = false; globalThis.fetch = async () => { called = true; return {}; };
r = await readReply(agent, ctx, 'Hello', 0);
assert.equal(called, false); assert.match(r.usage.note, /cost cap/);
console.log('model-merge: 5 of 5 passed');
