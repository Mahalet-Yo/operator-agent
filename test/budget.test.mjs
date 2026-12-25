// Tests the model budget (cost and token caps) and the fallback when the model is unavailable. Mocked endpoint, no network. Ours.
// Run: node test/budget.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReply, callCost } from '../src/model.js';
import { budgetLeft } from '../src/executor.js';
import { Registry, copyRegistry } from '../src/registry.js';

process.env.MODEL_MODE = 'llm'; process.env.NVIDIA_API_KEY = 'test-not-a-key'; delete process.env.OPENROUTER_API_KEY;
process.env.MODEL_TIMEOUT_MS = '200';
const free = { llm_name: 'mock-model', usd_per_1k_tokens: { in: 0, out: 0 } };
const priced = { llm_name: 'mock-model', usd_per_1k_tokens: { in: 0.1, out: 0.4 } };
const ctx = { text: 'y' }; const optOut = 'Please stop emailing us.';
const answer = (content, usage) => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }], usage }) });
const keep = setInterval(() => {}, 1000); // a real fetch holds a socket open; the mocks do not
let n = 0; const ok = () => n++;

// 1. Cost of a call: the provider's figure; else estimated from tokens at the record's price; else unknown.
assert.deepEqual(callCost(priced, { cost: 0.002, prompt_tokens: 1, completion_tokens: 1 }), { cost_usd: 0.002, cost_source: 'provider' }); ok();
assert.deepEqual(callCost(priced, { prompt_tokens: 1000, completion_tokens: 500 }), { cost_usd: 0.3, cost_source: 'estimated_from_tokens' }); ok();
assert.deepEqual(callCost({ llm_name: 'x' }, { prompt_tokens: 1000, completion_tokens: 500 }), { cost_usd: null, cost_source: 'unknown' }); ok();

// 2. NVIDIA sends usage without cost: the cost is estimated from tokens, not left null (free tier: $0, and says so).
globalThis.fetch = answer('{"intents":["opt_out"]}', { prompt_tokens: 700, completion_tokens: 60 });
let r = await readReply({ model: free }, ctx, optOut, 0.2);
assert.equal(r.usage.cost_usd, 0); assert.equal(r.usage.cost_source, 'estimated_from_tokens'); assert.equal(r.usage.tokens_in, 700); ok();
r = await readReply({ model: priced }, ctx, optOut, 0.2);
assert.equal(r.usage.cost_usd, 0.094); ok();

// 3. Daily caps reached: no call at all, offline reading, and the note says which cap.
let called = false; globalThis.fetch = async () => { called = true; return {}; };
r = await readReply({ model: free }, ctx, optOut, 0.2, 0);
assert.equal(called, false); assert.match(r.usage.note, /model-token cap/); assert.ok(r.cls.intents.includes('opt_out')); ok();
r = await readReply({ model: free }, ctx, optOut, 0, 5000);
assert.equal(called, false); assert.match(r.usage.note, /cost cap/); ok();

// 4. Model unavailable in five ways: each falls back to the offline reading, keeps the opt-out, and records why.
const failures = {
  network_error: async () => { throw new TypeError('fetch failed'); },
  timeout: (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason))),
  not_json: answer('Sure! It looks like an opt out to me.', {}),
  empty_answer: answer('', {}),
  rate_limited: async () => ({ ok: false, status: 429, json: async () => ({ error: 'rate limited' }) }),
};
for (const [name, f] of Object.entries(failures)) {
  globalThis.fetch = f;
  r = await readReply({ model: free }, ctx, optOut, 0.2);
  assert.ok(r.cls.intents.includes('opt_out'), `${name}: opt-out kept`);
  assert.equal(r.usage.model, 'offline-rules-v1', `${name}: offline reading`);
  assert.match(r.usage.note, /offline reading used/, `${name}: says so`); assert.ok(r.usage.error, `${name}: error recorded`); ok();
}

// 5. A call that answered but could not be read still used tokens: they are recorded so the token cap counts them.
globalThis.fetch = answer('not json at all', { prompt_tokens: 650, completion_tokens: 40 });
r = await readReply({ model: free }, ctx, optOut, 0.2);
assert.equal(r.usage.tokens_in, 650); assert.equal(r.usage.tokens_out, 40); assert.equal(r.usage.provider, 'nvidia'); ok();

// 6. Budget left: the owner's daily limit for all agents together binds when other agents have spent.
const agent = { id: 'conversation', model: { cost_cap_usd_per_day: 0.2, max_model_tokens_per_day: 60000 } };
const env = (mine, all, tokens) => ({ costToday: () => mine, costTodayAll: () => all, tokensToday: () => tokens });
assert.deepEqual(budgetLeft(agent, { limits: { max_daily_cost_usd: 0.5 } }, env(0.05, 0.1, 1000)), { usdLeft: 0.15000000000000002, tokensLeft: 59000 }); ok();
assert.ok(budgetLeft(agent, { limits: { max_daily_cost_usd: 0.5 } }, env(0.05, 0.5, 0)).usdLeft <= 0, 'owner limit reached stops this agent too'); ok();
assert.ok(budgetLeft(agent, { limits: { max_daily_cost_usd: 0.5 } }, env(0, 0, 60000)).tokensLeft <= 0); ok();

// 7. The registry: the agents' caps fit the owner's limit; a cap raised past it is reported.
assert.equal(new Registry(path.resolve('registry')).load().errors.length, 0); ok();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-test-'));
try {
  const reg = copyRegistry(path.join(tmp, 'registry'));
  const f = path.join(tmp, 'registry', 'agents', 'conversation.json'); const a = JSON.parse(fs.readFileSync(f, 'utf8'));
  a.model.cost_cap_usd_per_day = 0.4; fs.writeFileSync(f, JSON.stringify(a, null, 2));
  const errs = reg.load().errors;
  assert.ok(errs.some((e) => /add up to \$0\.7, over the owner's daily limit of \$0\.5/.test(e)), errs.join('; ')); ok();
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

clearInterval(keep);
console.log(`budget: ${n} of ${n} passed`);
