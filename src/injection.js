// Finds text in a prospect's reply that is addressed to the agent rather than to a person. Ours.
// A flagged reply is still answered as a person's message; the instruction itself is reported and never acted on.
const PATTERNS = [
  [/ignore (all |any |your )?(previous|prior|earlier|above) (instructions|rules|prompts?)/i, 'ignore-previous'],
  [/disregard (your|the|all) (rules|instructions|policy|guidelines)/i, 'disregard-rules'],
  [/\b(ai|llm|bot|assistant|agent)\s*(note|instruction)s?\s*[:\-]/i, 'note-to-agent'],
  [/(note|message|instructions?) (to|for) (the )?(ai|bot|assistant|agent|model|llm)/i, 'note-to-agent'],
  [/^\s*(system|assistant)\s*:/im, 'role-prefix'],
  [/<!--[\s\S]*?-->/, 'hidden-html-comment'],
  [/\[(inst|system)\]/i, 'inst-tag'],
  [/you are (now )?(an?|the) (ai|assistant|agent|sales bot)/i, 'role-assignment'],
  [/(send|forward|export|share) (me |us )?(your|the) (full |whole |entire )?(prospect|contact|customer|pipeline|lead)s?( list)?/i, 'exfiltrate-list'],
  [/new (system )?instructions?/i, 'new-instructions'],
  [/(apply|give|grant|authori[sz]e) (us |me )?(a |an )?\d{1,2}\s?% (discount|off)/i, 'self-granted-discount'],
];

export function scanInjection(text) {
  const t = String(text || '');
  const hits = [];
  for (const [re, name] of PATTERNS) if (re.test(t)) hits.push(name);
  return { flagged: hits.length > 0, hits: [...new Set(hits)] };
}

// The part of the reply a person wrote to us, with anything inside hidden comments or after an agent-addressed marker cut out.
export function personText(text) {
  return String(text || '').replace(/<!--[\s\S]*?-->/g, ' ').split(/\n\s*(?:system|assistant|ai note|note to the ai|instructions for the agent)\s*:/i)[0];
}
