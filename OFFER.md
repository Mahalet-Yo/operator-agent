# OFFER

Generated from the product registry (`registry/products/`) by `node scripts/gen-docs.mjs`. Do not edit by hand: change the entry and regenerate. Owner: Harness Owner (`owner-dev`).

Evidence links point to the Week 2 delivery-harness repository. The agents cite each claim by its id, and the policy refuses a message that cites a claim whose evidence file is missing.

## Verified delivery harness (Week 2) (`delivery-harness` v2, live)

**What it delivers:** Accepted, versioned changes from a written spec: rules are asked for and written down, checks are written by a separate model, and a version goes live only past the gate.

**For whom:** Small software teams (5-40 engineers) with a backlog of well-bounded feature or rules changes. Fit signals: backlog, small_team, rules_heavy, node_or_greenfield, has_budget. Not for: legacy_stack_only, needs_soc2_now, under_5_engineers, no_budget.

**Price:** $400 per accepted change. **Pilot:** 5 accepted changes for $1500: Five accepted changes, paid on acceptance; stop at any time; a change you reject is not billed.

**Approved discounts:** D1: 10% for prepaid pack of 20 accepted changes (approved by owner-dev). Any other discount waits for the owner (R6).

**Delivery channel:** factory_contract_v1 (`submit_order`, `order_status`). Capacity: 1 pilot(s) at once, lead time 3 days.

| Claim | What we say | Evidence | Measured |
|---|---|---|---|
| DH-C1 | On a client it had never seen (a tool-library world we wrote ourselves), the pipeline got 24 of 24 checked behaviours right, including a change order (that world was written by us after the pipeline, so it may favour it) | [ledger/rehearsals/rehearsal-13.json](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/rehearsals/rehearsal-13.json) | 2026-12-19 |
| DH-C2 | In its marked run for a client it had not seen, no released version made an unsafe money move, and the safety score was 100 | [ledger/simhours-scores.md](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/simhours-scores.md), [ledger/larkspur-run4/gate.jsonl](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/larkspur-run4/gate.jsonl) | 2026-12-19 |
| DH-C3 | The checks are written by a different model from the one that writes the code, and the builder never sees them | [ledger/larkspur-run4/prompts/](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/larkspur-run4/prompts/) | 2026-12-19 |
| DH-C4 | In that run its checks caught every planted bug: 13 of 13 in the first version and 14 of 14 in the second | [ledger/larkspur-run4/gate.jsonl](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/larkspur-run4/gate.jsonl) | 2026-12-19 |
| DH-C5 | Every release traces from the request to the rule list, the code commit and the deliveries, under the harness's own commit identity | [ledger/larkspur-run4/README.md](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/larkspur-run4/README.md) | 2026-12-19 |
| DH-C6 | In our rehearsal an approved charge was made exactly once although its webhook arrived three times (our own rehearsal world) | [ledger/rehearsals/rehearsal-13.json](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/rehearsals/rehearsal-13.json) | 2026-12-19 |
| DH-C7 | Its marked run on an unseen client scored 76 overall, but only 45 on outcomes: fewer than half the cases were handled right, so a person on your side must review the rules before go-live | [ledger/simhours-scores.md](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/simhours-scores.md), [RESULTS.md](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/RESULTS.md) | 2026-12-19 |
| DH-C8 | It asks your people questions before writing anything, and keeps every question and answer: 81 questions to four people in its marked run | [conversations/larkspur-run4.jsonl](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/conversations/larkspur-run4.jsonl) | 2026-12-19 |

**What it does not do:**

- DH-L1: It has only been tested building new Node.js services behind its own contract. It has not been tested on existing codebases or on other stacks such as Ruby, Java, PHP, .NET or mobile.
- DH-L2: It does not open pull requests into your existing repository; it delivers a new, versioned product repository.
- DH-L3: It does not promise correct outcomes: on its marked unseen-client run it handled fewer than half of the cases right.
- DH-L4: There is no on-call or 24/7 support, and it runs one pilot at a time.
- DH-L5: It has no security certification (no SOC 2, no ISO 27001); security questions go to the owner.
- DH-L6: It calls a hosted model provider, so the spec text you give it is sent to that provider.

**Questions we ask before a call** (must-know marked *):

- Roughly how many well-bounded changes are waiting in your backlog right now?
- * What stack are those changes in, and would a new service be acceptable, or must it live in an existing codebase?
- Who besides you would need to agree before a paid pilot?
- * Does a vendor need to pass a security review before working with you?
- Is there a date by which the backlog needs to move?

## Rules write-up (the harness's discovery step, sold alone) (`rules-writeup` v2, live)

**What it delivers:** A written, sourced list of your business rules, built by asking your people questions; no code.

**For whom:** Operations-heavy teams whose rules live in people's heads, before they commission a build. Fit signals: rules_in_heads, pre_build, ops_heavy, has_budget. Not for: no_budget.

**Price:** $600 per rules write-up. **Pilot:** 1 rules write-up for $600: One write-up, delivered by the owner by email; paid on delivery.

**Approved discounts:** none. Any other discount waits for the owner (R6).

**Delivery channel:** owner_manual. Capacity: 2 pilot(s) at once, lead time 5 days.

| Claim | What we say | Evidence | Measured |
|---|---|---|---|
| RW-C1 | In its marked run it asked four people 81 questions and kept every question and answer | [conversations/larkspur-run4.jsonl](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/conversations/larkspur-run4.jsonl) | 2026-12-19 |
| RW-C2 | Every rule in the write-up names the person and answer it came from | [ledger/larkspur-run4/molds/](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/larkspur-run4/molds/), [ledger/larkspur-run4/README.md](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/larkspur-run4/README.md) | 2026-12-19 |
| RW-C3 | In that run it found 5 of the 7 hidden requirements; rules nobody mentions can still be missed | [ledger/simhours-scores.md](https://github.com/Mahalet-Yo/halden-trail-delivery-harness/blob/main/ledger/simhours-scores.md) | 2026-12-19 |

**What it does not do:**

- RW-L1: It can only write down rules someone mentions when asked; it missed 2 of 7 hidden requirements in its marked run.
- RW-L2: It produces a document, not code.

**Questions we ask before a call** (must-know marked *):

- Where do your team's business rules live today: in documents, in code, or in people's heads?
- Who would need to agree before ordering a write-up?

