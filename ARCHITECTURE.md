# Architecture

## Agents

Five agents are records in [registry/agents/](registry/agents/), all run by one executor ([src/executor.js](src/executor.js)). `prospect-facing` and `base` are abstract parents. A child inherits from its parent and changes only what differs, with two limits: the "kept out" list is a union, so a child can only add to it, and tool tiers can only be raised by policy, never lowered.

| Agent | Role | Tools (tier in its record) | Started by |
|---|---|---|---|
| lead | Plans the week, forecasts and scores the forecast, changes the plan, reports goal pace, asks the owner about unwritten rules | `report_owner`, `ask_owner`, `record_forecast`, `score_forecast` (act); `adjust_plan` (act and tell) | 4-hourly heartbeat, week start, week end, owner rule change |
| research | Scores one company's directory entry against every live product's fit signals; creates the prospect or disqualifies | `create_prospect`, `disqualify` (act) | `prospect.discovered` (daily batch) |
| outreach | First message and follow-ups to one prospect from approved templates, claims by id, one discovery question | `send_email` (wait for approval; act and tell once trusted, R16), `schedule_followup`, `close_commitment`, `mark_no_response` (act) | `prospect.qualified`, `followup.due` |
| conversation | Reads one reply as quoted data; records facts; answers from claims and limits; opt-out, forget, discount, security hand-off; books calls | `send_email` (as outreach), `book_call`, `handoff_owner`, `flag_to_owner`, `forget_person`, `add_contact` (act and tell), `request_discount_approval` (approval), facts and commitments (act) | `reply.received`, `approval.decided` |
| delivery | Turns a signed pilot into an order on the product's delivery channel; polls status; tells the customer | `submit_order` (approval), `order_status`, `send_email` with the pilot template only (act) | `pilot.signed`, heartbeat |

**How work moves.** Events come from the market, through the mail sandbox, and from the owner, through approvals, registry changes, the kill file and call outcomes. Schedules add the heartbeat, the daily research batch, follow-up times and week boundaries. All of them enter one queue ([src/worker.js](src/worker.js)). The worker routes each event to the agents whose `triggers` name it. Adding a specialist is a new record with triggers, not a code change. Agents never call each other: they hand work on by writing state (pipeline stage, memory, a scheduled event) that starts the next agent. The lead coordinates by plan and report, not by relaying messages.

## One agent or several: the choices and their measured effect
- **Split research, outreach, conversation and delivery.** Each sees only its own sources. Over seeds 1 to 3 the split assembled 1,186,440 context tokens. With every agent given the union of all recipes (one shared view, `ABLATE=single_agent`), the same weeks assembled 3,187,342: **2.69 times as many**. The largest change is the delivery agent, at 228 against 3,110 tokens per step on average. End states were the same in both: 63 of 63 cases ([evals/results/split-vs-single.json](evals/results/split-vs-single.json), [ablate-single_agent.md](evals/results/ablate-single_agent.md)). Because the offline brains decide the same way with more context, this measures cost, not accuracy.
- **One agent where splitting would cost more.** Booking, opt-out, discount asks, the security hand-off and answers all stay in the conversation agent, because they are decisions about one thread on the same context (Yan 2025). The evidence for that rule came from a split we did make: outreach and conversation both scheduled follow-ups for one prospect, and the stale one broke a promise (interim scenario S2; 3 messages sent while Ada was away when the fix is off). The fix gives each prospect one follow-up schedule, and the latest one written wins.
- **The lead does not write to prospects or read message bodies.** Its context is counts and ids: at most 716 tokens.

## Persistence and recovery
- **Checkpoint:** `state/state.json` (clock, queue, handled ids, orders, plan) is written atomically after every event and every enqueue.
- **Store:** memory (`memory/memory.jsonl`), the pipeline, the approvals queue and the run's registry copy are files.
- **Exactly once:** an event is marked handled only after its handler returns, so a crash re-runs it. Every external effect (send, booking, order) goes through the effects ledger ([src/ledger.js](src/ledger.js)). The ledger records an intent, does the effect, then records done. On a re-run, done returns the stored result. An intent with no done is reconciled with the service by its key (`mail.lookup`, `calendar.lookup`, `order_status`) before anything is redone.
- **Deterministic keys:** keys come from the action itself (`send:<prospect>:<template>:<trigger>`, `order:pilot-<hash of prospect and product>`). Duplicate events are dropped by id, and duplicate reply text by fingerprint.
- **Result:** in the submitted week, 3 injected crashes were handled with 2 effects reconciled and nothing repeated. With reconcile off, the same crashes repeat 2 messages.
- **Approvals across changes:** an approved message is sent only if its text is unchanged. If a price or claim changed in between, it goes back to the owner (3 times in the submitted week, after the owner's first edit).

## Policy tiers

[src/policy.js](src/policy.js) gives every proposed action a tier before it runs: **act**, **act and tell the owner**, **wait for approval**, **never**, or **defer** (not now: minimum gap, daily cap, capacity). The tool's tier in the agent record is the floor. Rules read live from the registry can only raise it. R16 is the one exception: after 3 clean approvals, a template's sends drop from approval to act-and-tell, and it can never lower a block. Three checks are in code as well as in entries, so no registry edit removes them: the kill switch, opt-out and suppression, and actions that follow an instruction found in a reply. Approved actions are checked again when they run, so an opt-out or price change made after the approval still wins. A reply that was blocked for its content is handed to the owner, so no thread is left with nobody.

## How a product, rule or agent enters
- **Product:** a JSON entry in `registry/products/` that passes [product.schema.json](registry/schemas/product.schema.json). Every claim's evidence file must exist in the Week 2 repository, and a claim that uses a phrase the owner banned is withheld. The second product (`rules-writeup`, channel `owner_manual`; named `mold-review` in the submitted week's records) went through the same five agents from its entry alone: 4 companies, 1 pilot delivered, 2 calls and 1 decline in the submitted week.
- **Owner rule:** an entry in `registry/rules/` naming a check. A rule using an existing check (`excluded_segment`, `min_gap_days`, ...) needs no code, and reaches every agent whose rule view lists that check. In the submitted week the owner added R17 and changed R4 as entries; both held from the next action. A new kind of check is code in `policy.js`.
- **Agent:** a record in `registry/agents/` with its recipe, tools and triggers. An entry that fails its schema, names a missing parent, or names an unknown agent or owner is excluded and reported, and is never run.
- **Templates and prices:** templates are entries with a status (a new one waits for the owner, R7). Prices live only in the product entry, the single source every message is composed from.
