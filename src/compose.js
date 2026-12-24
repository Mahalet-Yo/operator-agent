// Composes a message from an approved template and registry parts: claims by id, the live price, a registry question,
// an answer built from objections and limits. A model can choose the parts; it cannot write a claim. Ours.
import { fmtTime } from './util.js';

export function claimLines(product, ids) {
  return ids.map((id) => product.claims.find((c) => c.id === id)).filter(Boolean)
    .map((c) => `- ${c.text}${c.caveat ? ` (${c.caveat})` : ''}. Evidence: ${c.evidence.map((e) => e.path).join(', ')} [${c.id}]`).join('\n');
}

export function priceLine(product, discount) {
  const o = product.offer; const cur = o.currency === 'USD' ? '$' : `${o.currency} `;
  let s = `The price is ${cur}${o.price} per ${o.unit}; the pilot is ${o.pilot.units} ${o.unit}${o.pilot.units > 1 ? 's' : ''} for ${cur}${o.pilot.price} (${o.pilot.terms}).`;
  if (discount) s += ` With the approved ${discount.pct}% discount (${discount.condition}) it is ${cur}${Math.round(o.price * (1 - discount.pct / 100) * 100) / 100} per ${o.unit}.`;
  return s;
}

export const slotLabel = (slot) => `on ${fmtTime(slot).replace(/^d(\d+)/, 'day $1 at')}`;

export function compose(action, reg, memory) {
  const t = reg.templates.find((x) => x.id === action.template_id);
  const product = (process.env.ABLATE || '').includes('price_snapshot') ? (globalThis.__PRICE_SNAP ??= {})[action.product_id] ??= reg.products.find((p) => p.id === action.product_id) : reg.products.find((p) => p.id === action.product_id);
  if (!t) return { ...action, body: '', subject: '', compose_error: `no template ${action.template_id}` };
  const s = action.slots || {};
  const fill = {
    first_name: s.first_name || 'there', company: s.company || '', product_name: product?.name || '', outcome: product?.delivers.outcome || '',
    claims: product ? claimLines(product, action.claims || []) : '', question: s.question || '', answer: s.answer || '',
    price_line: s.price ? priceLine(product, s.discount) : '', slot: s.slot != null ? slotLabel(s.slot) : '',
    commitment_line: s.commitment_line || '', status: s.status || '', status_note: s.status_note || '', order_id: s.order_id || '',
    sign_off: reg.owner.voice.sign_off,
  };
  const sub = (str) => str.replace(/\{\{(\w+)\}\}/g, (_, k) => fill[k] ?? '').replace(/\n{3,}/g, '\n\n').trim();
  let body = sub(t.body); let subject = sub(t.subject);
  // Apply what the owner taught by editing earlier drafts (business memory, key owner_edit:*).
  const applied = [];
  for (const e of memory.list('business', 'business', 'owner_edit:')) {
    const { find, replace } = e.value;
    if (find && body.includes(find)) { body = body.split(find).join(replace); applied.push(e.key); }
  }
  return { ...action, subject, body, template_version: t.version, product_version: product?.version, owner_version: reg.owner.version, owner_edits_applied: applied, body_free_text: action.body_free_text || '' };
}
