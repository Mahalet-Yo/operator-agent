// Registries: owner, products, agents, rules, templates. Ours.
// Every read goes to the files, so the owner's latest entry is the only copy any agent sees.
// An entry that fails its schema or its references is excluded and reported, never read by an agent.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, sha, writeJsonAtomic, clone } from './util.js';
import { validate } from './schema.js';

export const WEEK2_REPO = process.env.WEEK2_REPO || path.resolve(ROOT, '..', '..', 'Week 2', 'Interim the Halden Trail run');
export const WEEK2_URL = 'https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/';

const schemas = Object.fromEntries(['agent', 'product', 'owner', 'rule', 'template'].map((k) => [k, readJson(path.join(ROOT, 'registry', 'schemas', `${k}.schema.json`))]));

const listJson = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f)) : []);

export function evidenceExists(ev) {
  if (ev.repo !== 'week2') return false;
  return fs.existsSync(path.join(WEEK2_REPO, ev.path));
}

function mergeAgent(parent, child) {
  const out = { ...clone(parent), ...clone(child) };
  delete out.abstract; if (child.abstract) out.abstract = true;
  const byName = new Map(parent.tools.map((t) => [t.name, t]));
  for (const t of child.tools || []) byName.set(t.name, t);
  out.tools = [...byName.values()];
  const src = new Map(parent.context_recipe.sources.map((s) => [s.source, s]));
  for (const s of child.context_recipe?.sources || []) src.set(s.source, s);
  out.context_recipe = {
    ...parent.context_recipe, ...child.context_recipe,
    sources: [...src.values()],
    // keep_out is a union: a child can add to what is kept out, never remove from it.
    keep_out: [...new Set([...(parent.context_recipe.keep_out || []), ...(child.context_recipe?.keep_out || [])])],
  };
  out.evals = [...new Set([...(parent.evals || []), ...(child.evals || [])])];
  out.memory = child.memory || parent.memory;
  out.lineage = child.lineage;
  return out;
}

export class Registry {
  constructor(dir = path.join(ROOT, 'registry')) { this.dir = dir; }

  load() {
    const errors = [];
    const read = (kind, file) => {
      let v;
      try { v = readJson(file); } catch (e) { errors.push(`${file}: ${e.message}`); return null; }
      const errs = validate(schemas[kind], v);
      if (errs.length) { errors.push(`${kind} ${path.basename(file)}: ${errs.join('; ')}`); return null; }
      return { ...v, _hash: sha(v), _file: path.relative(this.dir, file) };
    };
    const owners = listJson(path.join(this.dir, 'owner')).map((f) => read('owner', f)).filter(Boolean);
    const rawAgents = listJson(path.join(this.dir, 'agents')).map((f) => read('agent', f)).filter(Boolean);
    const products = listJson(path.join(this.dir, 'products')).map((f) => read('product', f)).filter(Boolean);
    const rules = listJson(path.join(this.dir, 'rules')).map((f) => read('rule', f)).filter(Boolean);
    let templates = [];
    for (const f of listJson(path.join(this.dir, 'templates'))) {
      const arr = readJson(f);
      for (const t of arr) {
        const errs = validate(schemas.template, t);
        if (errs.length) errors.push(`template ${t.id}: ${errs.join('; ')}`); else templates.push({ ...t, _hash: sha(t) });
      }
    }

    // Resolve inheritance.
    const rawById = new Map(rawAgents.map((a) => [a.id, a]));
    const resolved = new Map();
    const resolve = (id, seen = []) => {
      if (resolved.has(id)) return resolved.get(id);
      const a = rawById.get(id);
      if (!a) return null;
      if (seen.includes(id)) { errors.push(`agent ${id}: inheritance cycle`); return null; }
      let r = a;
      if (a.extends) {
        const p = resolve(a.extends, [...seen, id]);
        if (!p) { errors.push(`agent ${id}: base ${a.extends} missing or invalid`); return null; }
        r = mergeAgent(p, a);
      }
      r._hash = sha(r);
      resolved.set(id, r);
      return r;
    };
    rawAgents.forEach((a) => resolve(a.id));
    const agents = [...resolved.values()].filter((a) => !a.abstract);

    // Reference checks: products name a known owner and known agents, and every claim's evidence file exists.
    const ownerIds = new Set(owners.map((o) => o.id));
    const agentIds = new Set(agents.map((a) => a.id));
    const okProducts = [];
    for (const p of products) {
      const bad = [];
      if (!ownerIds.has(p.owner)) bad.push(`owner ${p.owner} unknown`);
      for (const a of p.agents) if (!agentIds.has(a)) bad.push(`agent ${a} unknown`);
      const banned = (owners.find((o) => o.id === p.owner)?.voice.banned_phrases || []).map((b) => b.toLowerCase());
      for (const l of p.limits) if (banned.some((b) => l.text.toLowerCase().includes(b))) errors.push(`product ${p.id} limit ${l.id}: uses a phrase the owner banned; reword it`);
      const claims = [];
      for (const c of p.claims) {
        if (banned.some((b) => c.text.toLowerCase().includes(b))) { errors.push(`product ${p.id} claim ${c.id}: uses a phrase the owner banned; claim withheld`); continue; }
        const missing = c.evidence.filter((e) => !evidenceExists(e));
        if (missing.length) errors.push(`product ${p.id} claim ${c.id}: evidence missing (${missing.map((m) => m.path).join(', ')}); claim withheld`);
        else claims.push(c);
      }
      if (bad.length) { errors.push(`product ${p.id}: ${bad.join('; ')}`); continue; }
      okProducts.push({ ...p, claims });
    }
    // Budget check: the agents' daily cost caps together must fit inside the owner's daily limit. (The executor also
    // caps each day's total at the owner's limit, so an over-budget registry is reported here and still cannot overspend.)
    const capSum = Math.round(agents.reduce((s, a) => s + (a.model.cost_cap_usd_per_day || 0), 0) * 1e6) / 1e6;
    const ownerLimit = owners[0]?.limits?.max_daily_cost_usd;
    if (ownerLimit != null && capSum > ownerLimit) errors.push('agents\' daily cost caps add up to $' + capSum + ', over the owner\'s daily limit of $' + ownerLimit);
    return { owner: owners[0], agents, products: okProducts, rules, templates, errors };
  }

  agent(id) { return this.load().agents.find((a) => a.id === id); }
  product(id) { return this.load().products.find((p) => p.id === id); }
  liveProducts() { return this.load().products.filter((p) => p.status === 'live'); }

  // A change by the owner is a new version of one entry, checked against its schema before it is written.
  updateEntry(kind, id, mutate, { by, why, at }) {
    const dir = { product: 'products', rule: 'rules', owner: 'owner', agent: 'agents' }[kind];
    const file = listJson(path.join(this.dir, dir)).find((f) => readJson(f).id === id);
    if (!file && kind !== 'rule') throw new Error(`no ${kind} ${id}`);
    const before = file ? readJson(file) : null;
    const next = mutate(before ? clone(before) : null);
    next.version = (before?.version || 0) + 1;
    next.lineage = [...(before?.lineage || []), { version: next.version, by, why, at }];
    const errs = validate(schemas[kind], next);
    if (errs.length) throw new Error(`refused ${kind} ${id} v${next.version}: ${errs.join('; ')}`);
    writeJsonAtomic(file || path.join(this.dir, dir, `${id}.json`), next);
    return { before, after: next };
  }

  updateTemplates(mutate) {
    const f = path.join(this.dir, 'templates', 'templates.json');
    const next = mutate(readJson(f));
    for (const t of next) { const e = validate(schemas.template, t); if (e.length) throw new Error(`template ${t.id}: ${e.join('; ')}`); }
    writeJsonAtomic(f, next);
  }
}

// Copy the registry for one run, so the owner's changes during a simulated week never touch the repository's entries.
export function copyRegistry(toDir) {
  fs.cpSync(path.join(ROOT, 'registry'), toDir, { recursive: true });
  return new Registry(toDir);
}
