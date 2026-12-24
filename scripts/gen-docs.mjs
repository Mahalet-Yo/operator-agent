// Writes OFFER.md and RULES.md from the registry, so the documents and the entries never disagree. Ours.
// Usage: node scripts/gen-docs.mjs          write both
//        node scripts/gen-docs.mjs --check  exit 1 if either file differs from what the registry gives
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/util.js';
import { Registry, WEEK2_URL } from '../src/registry.js';

const reg = new Registry().load();
if (reg.errors.length) { console.error('registry errors:\n' + reg.errors.join('\n')); process.exit(1); }
const cur = (p) => (p.offer.currency === 'USD' ? '$' : p.offer.currency + ' ');

const offer = [
  '# OFFER',
  '',
  `Generated from the product registry (\`registry/products/\`) by \`node scripts/gen-docs.mjs\`. Do not edit by hand: change the entry and regenerate. Owner: ${reg.owner.display_name} (\`${reg.owner.id}\`).`,
  '',
  'Evidence links point to the Week 2 delivery-harness repository. The agents cite each claim by its id, and the policy refuses a message that cites a claim whose evidence file is missing.',
  '',
  ...reg.products.flatMap((p) => [
    `## ${p.name} (\`${p.id}\` v${p.version}, ${p.status})`,
    '',
    `**What it delivers:** ${p.delivers.outcome}.`,
    '',
    `**For whom:** ${p.delivers.for_whom}. Fit signals: ${p.delivers.fit_signals.join(', ')}. Not for: ${p.delivers.disqualifiers.join(', ') || '-'}.`,
    '',
    `**Price:** ${cur(p)}${p.offer.price} per ${p.offer.unit}. **Pilot:** ${p.offer.pilot.units} ${p.offer.unit}${p.offer.pilot.units > 1 ? 's' : ''} for ${cur(p)}${p.offer.pilot.price}: ${p.offer.pilot.terms}.`,
    '',
    `**Approved discounts:** ${p.offer.approved_discounts.length ? p.offer.approved_discounts.map((d) => `${d.id}: ${d.pct}% for ${d.condition} (approved by ${d.approved_by})`).join('; ') : 'none'}. Any other discount waits for the owner (R6).`,
    '',
    `**Delivery channel:** ${p.delivery_channel.kind}${p.delivery_channel.submit_tool ? ` (\`${p.delivery_channel.submit_tool}\`, \`${p.delivery_channel.status_tool}\`)` : ''}. Capacity: ${p.capacity.pilots_at_once} pilot(s) at once, lead time ${p.capacity.lead_time_days} days.`,
    '',
    '| Claim | What we say | Evidence | Measured |',
    '|---|---|---|---|',
    ...p.claims.map((c) => `| ${c.id} | ${c.text}${c.caveat ? ` (${c.caveat})` : ''} | ${c.evidence.map((e) => `[${e.path}](${WEEK2_URL}${e.path})`).join(', ')} | ${c.measured_at} |`),
    '',
    '**What it does not do:**',
    '',
    ...p.limits.map((l) => `- ${l.id}: ${l.text}.`),
    '',
    `**Questions we ask before a call** (must-know marked *):`,
    '',
    ...p.discovery_questions.map((q) => `- ${q.must_know_before_call ? '* ' : ''}${q.question}`),
    '',
  ]),
].join('\n');

const rules = [
  '# RULES',
  '',
  `Generated from the rule registry (\`registry/rules/R*.json\`) by \`node scripts/gen-docs.mjs\`. Each rule is one entry; a change is a new version of that entry, checked against \`registry/schemas/rule.schema.json\`. The policy check (\`src/policy.js\`) reads the entries at every action.`,
  '',
  'Tier on breach: **never** blocks the action; **approve** queues it for the owner; **act_notify** lets it run and tells the owner; a deferral ("not now") is noted where it applies.',
  '',
  '| # | Rule | Scope | Owner | Check | Tier on breach | Version |',
  '|---|---|---|---|---|---|---|',
  ...reg.rules.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))).map((r) => `| ${r.id} | ${r.text}${Object.keys(r.params).length ? ` (params: ${JSON.stringify(r.params)})` : ''} | ${r.scope.kind}${r.scope.id ? ': ' + r.scope.id : ''} | ${r.owner} | \`${r.check}\` | ${r.tier_on_breach || '-'} | v${r.version} from ${r.effective_from} |`),
  '',
  'Three protections are in code as well as in these entries, so that no registry edit can remove them: the kill switch, the opt-out and suppression check (R1, R10), and refusing actions that follow an instruction found in a reply (R11). See ARCHITECTURE.md.',
  '',
  'In the sales week the owner changed R4 (3 to 4 days, day 14) and added R17 (public sector, when the lead agent asked about unwritten rules). Those changes live in the run\'s copy of the registry, not here.',
  '',
].join('\n');

const files = { 'OFFER.md': offer + '\n', 'RULES.md': rules + '\n' };
if (process.argv.includes('--check')) {
  const stale = Object.entries(files).filter(([f, s]) => !fs.existsSync(path.join(ROOT, f)) || fs.readFileSync(path.join(ROOT, f), 'utf8') !== s).map(([f]) => f);
  if (stale.length) { console.error(`out of date: ${stale.join(', ')}; run node scripts/gen-docs.mjs`); process.exit(1); }
  console.log('OFFER.md and RULES.md match the registry');
} else { for (const [f, s] of Object.entries(files)) fs.writeFileSync(path.join(ROOT, f), s); console.log('wrote OFFER.md, RULES.md'); }
