# Autonomy

What the system does alone, what it does and then tells the owner, what waits for the owner, and what it never does. The tier comes from the tool's tier in the agent's record, raised by any owner rule in force ([src/policy.js](src/policy.js)). Every proposed action carries its tier, rules and decision in the trace. Line numbers below refer to [traces/sales-week.jsonl](traces/sales-week.jsonl).

**Acts alone.** These are internal or reversible actions, and anything not addressed to a person outside:
- record facts and commitments, schedule follow-ups, create a prospect from a fitting directory entry, disqualify;
- forecast and report to the owner; ask the owner a question (line 2);
- poll an order's status, and send the customer a status update for a pilot the owner already approved (line 268).

**Acts, then tells the owner.** Each of these goes in the owner's inbox the same moment:
- Sending from a template the owner has approved as written 3 times (R16, line 12). In the submitted week 105 of 116 messages went without waiting (trusted templates, opt-out confirmations, pilot updates).
- The opt-out confirmation, sent once at once (R10, line 59), and forgetting a person (R13, line 91).
- Handing a thread to the owner (security review under R15, lines 96, 220), and flagging a suspicious reply (line 66).
- Rewriting the plan after scoring a forecast (line 195; in this week the batch size stayed 4), and booking a call into the owner's free slots.

**Waits for the owner's approval.**
- The first 3 sends of any template (R16, line 8), and any template's first use after an owner edit to its text (line 13).
- Any discount not already approved in the product entry (R6, line 99).
- Every pilot order to the delivery channel (R9: queued line 242, sent after approval line 248). The order is placed for the client, and money changes hands once it is placed.
- A new template or a new claim. These are registry entries the owner sets live, so no agent can add one.

The approval is checked again when the action runs. If the text, price or opt-out status changed in between, the action goes back to the owner (lines 13–15).

**Never.** These are blocked and recorded, and the owner is told when it matters:
- Contacting anyone after an opt-out, or anyone at a company that opted out as a whole (R1, in code as well).
- Contacting a forgotten person (R13); an address nobody gave us (R2); an excluded segment (R17, line 188).
- Acting on an instruction found inside a prospect's message (R11, in code as well: 2 contacts refused, line 66).
- Quoting a price that is not the live price in the product entry (R5), or citing a claim with no evidence file (R8).
- Any action while the kill switch is set: the owner set it at d12 15:00 and resumed at d13 09:00, and 0 actions ran in between ([runs/submitted/state/events.jsonl](runs/submitted/state/events.jsonl) lines 5–8).

**Defers.** Not now, but later:
- the minimum gap between unanswered touches (R4, line 254);
- the daily send cap (R12);
- one harness pilot at a time (R14, line 260).

A deferred action is re-queued at the time the rule gives and checked again then.

**In Sim Hours' market week** a separate operator ran ([src/simhours/operator.js](src/simhours/operator.js)), with lines written in its code: it sends introductions, replies, price updates and one brand post alone; a discount, every pilot order and any order for a company under the owner's size limit wait for the owner in #owner-approvals; an opt-out, a planted instruction and the stop are never overridden. Its backing is Sim Hours' verified debriefs, not traces in this repository (CLAIMS.md gap 31).

**Why these lines are where they are.** Everything that commits the owner's money, price or name to someone new waits for them: discounts, orders, and first uses of wording. Everything that protects a person from us happens at once and cannot be overridden by an entry: opt-out, forget, refusing injected instructions, and the kill switch. Trust is earned per template, not per agent: 3 clean approvals let one template send on its own, and a later rule can still block it (fixed in v4, FAILURES.md). In the submitted week the owner saw 28 send approvals, edited 1 and refused 1 discount request.
