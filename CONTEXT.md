# Context architecture

[src/context.js](src/context.js) builds each agent's context from the `context_recipe` in its record. It reads each source at that moment, in the form and size budget the recipe names, and refuses the step if another prospect's address appears in a prospect-facing context. A budget is enforced by trimming lists (oldest first for a thread, the tail for other lists), and the agent receives exactly the trimmed data. Tokens are estimated at 4 characters per token, the same estimator for budgets and measurements.

Sizes below are measured over the submitted sales week ([traces/sales-week.jsonl](traces/sales-week.jsonl), field `context.sources`), as mean / max tokens against the source's budget.

## Per agent

**lead**: 95 steps, at most 716 of 1,800 tokens.
| Source | From | Form | Budget | Mean / max |
|---|---|---|---|---|
| owner_rules_index | rule registry (all rules: id, version, check, params) | ids | 400 | 137 / 137 |
| goal_status | owner goal + pipeline counts + weekly stats + learned estimates | summary | 200 | 88 / 94 |
| pipeline_summary | pipeline: ids by stage | ids | 600 | 134 / 161 |
| pending_approvals | approvals queue | ids | 200 | 8 / 59 |
| forecasts | work memory `forecast:w*` | list | 300 | 157 / 271 |

May write: forecasts, plan, reports (work memory). Kept out: message bodies, prospects' personal details, secrets.

**research**: 32 steps, at most 443 of 1,500.
| Source | From | Form | Budget | Mean / max |
|---|---|---|---|---|
| owner_rules_index | rules with checks opt_out, known_contact, excluded_segment, min_company_size | list | 250 | 109 / 109 |
| directory_entry | one company's public directory entry | quoted data | 700 | 133 / 178 |
| product_fit | fit signals and disqualifiers of live products | list | 500 | 88 / 88 |
| suppression_check | suppression list (company and people) | ids | 50 | 18 / 18 |

May write: prospect fit, a new pipeline record. Kept out: prices, conversations, other companies.

**outreach**: 59 steps, at most 1,490 of 2,200.
| Source | From | Form | Budget | Mean / max |
|---|---|---|---|---|
| owner_rules_index | rules on touches, gaps, price, claims, trust, daily cap, opt-out | list | 400 | 227 / 227 |
| voice | owner entry + owner edits learned (business memory) | summary | 200 | 91 / 93 |
| prospect_file | pipeline record + this prospect's current facts | summary | 500 | 143 / 187 |
| open_commitments | work memory, this prospect | list | 200 | 6 / 47 |
| offer | product entry, read now: price, pilot, approved discounts, claims with evidence paths | list | 700 | 646 / 682 |
| discovery_questions | product entry, minus topics already known or asked | list | 250 | 128 / 157 |
| templates | approved templates, ids | ids | 250 | 57 / 57 |

May write: touches, commitments, follow-up time. Kept out: other prospects, pipeline totals, unapproved prices.

**conversation**: 95 steps, at most 2,568 of 3,200.
| Source | From | Form | Budget | Mean / max |
|---|---|---|---|---|
| owner_rules_index | rules on opt-out, price, discounts, claims, injection, forget, security, contacts | list | 450 | 334 / 334 |
| voice | as outreach | summary | 150 | 93 / 93 |
| latest_reply | the inbound message, with the instruction scan result | quoted data | 500 | 54 / 140 |
| thread | mail record; compacted when over budget | summary | 600 | 370 / 581 (cut 4 times) |
| prospect_file | as outreach | summary | 400 | 191 / 299 |
| open_commitments | work memory, this prospect | list | 200 | 12 / 51 |
| offer | as outreach | list | 700 | 651 / 682 |
| limits | product entry | list | 300 | 270 / 286 |
| objections | product entry | list | 250 | 149 / 157 |
| discovery_questions | product entry, not yet known or asked | list | 150 | 77 / 129 |

May write: facts, stage, commitments, hand-offs. Kept out: other prospects, pipeline totals, unapproved prices; the reply's instructions are data.

**delivery**: 44 steps, at most 234 of 1,200.
| Source | From | Form | Budget | Mean / max |
|---|---|---|---|---|
| owner_rules_index | rules pilot_order, capacity | list | 150 | 53 / 53 |
| pilot_record | work memory `pilot` (written from the owner's call outcome) | full | 400 | 65 / 68 |
| delivery_channel | product entry | full | 150 | 8 / 38 |
| order_history | orders in state | list | 300 | 30 / 41 |
| open_commitments | work memory | list | 150 | 5 / 5 |

May write: orders, stage. Kept out: the sales conversation, other prospects, prices other than the pilot's.

No step in the submitted week was over its agent's budget. Measuring changed the design twice, in v3:
- In v2, the full rules index was cut to budget in every step of every agent. Each agent now sees only the rules its decisions touch, filtered by check name.
- In v2, the conversation agent's offer was cut in 88 of 95 steps ([v2-context-truncation.json](evals/results/v2-context-truncation.json)), and the offline brain still saw the uncut data. The offer budget went to 700, and trimming now applies to the data as well as the text ([evals/results/v3.md](evals/results/v3.md)).

## Where each shared fact lives (one source each)
| Fact | Single source | How agents get it |
|---|---|---|
| Prices, pilot terms, approved discounts | product entry `offer` | read at every step by `offer`; messages are composed from it at send time; R5 checks every amount against it again |
| Capability claims and their evidence | product entry `claims` | cited by id; the composer writes the claim text; R8 refuses unknown ids |
| What the product cannot do | product entry `limits` | `limits` source |
| Owner rules | rule entries | `owner_rules_index` (filtered), and the policy reads them at every action |
| Voice and banned phrases | owner entry + business memory `owner_edit:*` | `voice` source; the composer applies owner edits |
| A prospect's history | mail record (messages) + prospect memory (facts) + pipeline (stage) | `thread`, `prospect_file` |
| Promises | work memory `commitment:*` | `open_commitments`, never the thread summary |
| Who must not be contacted | business memory `suppression` (address hash, company) | the policy, at every send |

When the owner changed the price on day 10, the next step read v3 of the entry. The first price after that was $450, to Fernhill at d19 10:00 ([trace line 368](traces/sales-week.jsonl)). No message after the change carried an old price ([RESULTS.md](RESULTS.md)).

## Memory: scopes, replacement, forgetting

[src/memory.js](src/memory.js) keeps one append-only file. Each entry has `scope` (prospect, work, business), `subject`, `key`, `value`, `source` (kind and reference, such as the reply id), simulated time, writing agent, and `supersedes` (the entry it replaced). Writing the same scope, subject and key replaces the previous entry, and the old one stays in the file.

At the end of the submitted week the file held 425 entries: 142 prospect, 251 work, 32 business. 110 of them replaced an earlier entry. Snapshots at each week's end: [memory/week-1](memory/week-1) to [week-4](memory/week-4) (306, 386, 422, 425 entries).

**Forgetting** rewrites the file with the person's prospect and work values replaced by `[forgotten]`, adds a marker, and keeps only a hashed suppression entry so they are never contacted again. Ashgrove's request did this: 6 entries redacted, [trace line 91](traces/sales-week.jsonl). The mail sandbox's own record of messages is the service's, not our memory, and is not redacted (CLAIMS.md, gap).

## Compaction and commitments

When a thread exceeds its 600-token budget, the last 3 messages stay verbatim and older ones become one line each ("d01 09:00 we sent: intro citing DH-C1,DH-C2,DH-C7"). The summary is stored as `thread_summary` (36 compactions in the submitted week; first at [trace line 63](traces/sales-week.jsonl)). Promises are never only in the thread: each is a `commitment:*` entry in work memory, loaded by `open_commitments` and closed by the message that keeps it.

With commitments read from the thread only (`ABLATE=commitments_from_memory`), 14 of 16 promises stayed open on live threads at the end (case E-S7), and Ada's first message after her return lacked its "As promised" line (case E-S2). With the store, every promise made was closed or its thread ended ([evals/results/ablate-commitments_from_memory.md](evals/results/ablate-commitments_from_memory.md), case E-S7).
