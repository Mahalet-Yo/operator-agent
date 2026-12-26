# Architecture

## Agents

Five agents are records in [registry/agents/](registry/agents/), all run by one executor ([src/executor.js](src/executor.js)). `prospect-facing` and `base` are abstract parents; a child changes only what differs, can only add to the "kept out" list, and its tool tiers can only be raised by policy.

| Agent | Role | Tools (tier in its record) | Started by |
|---|---|---|---|
| lead | Plans the week, forecasts and scores the forecast, changes the plan, reports goal pace, asks the owner about unwritten rules | `report_owner`, `ask_owner`, `record_forecast`, `score_forecast` (act); `adjust_plan` (act and tell) | 4-hourly heartbeat, week start, week end, owner rule change |
| research | Scores one company's directory entry against every live product's fit signals; creates the prospect or disqualifies | `create_prospect`, `disqualify` (act) | `prospect.discovered` (daily batch) |
| outreach | First message and follow-ups to one prospect from approved templates, claims by id, one discovery question | `send_email` (wait for approval; act and tell once trusted, R16), `schedule_followup`, `close_commitment`, `mark_no_response` (act) | `prospect.qualified`, `followup.due` |
| conversation | Reads one reply as quoted data; records facts; answers from claims and limits; opt-out, forget, discount, security hand-off; books calls | `send_email` (as outreach), `book_call`, `handoff_owner`, `flag_to_owner`, `forget_person`, `add_contact` (act and tell), `request_discount_approval` (approval), facts and commitments (act) | `reply.received`, `approval.decided` |
| delivery | Turns a signed pilot into an order on the product's delivery channel; polls status; tells the customer | `submit_order` (approval), `order_status`, `send_email` with the pilot template only (act) | `pilot.signed`, heartbeat |

**How work moves.** Events from the market (through the mail sandbox), from the owner (approvals, registry changes, the kill file, call outcomes) and from schedules (heartbeat, daily research batch, follow-up times, week boundaries) enter one queue ([src/worker.js](src/worker.js)), which routes each event to the agents whose `triggers` name it; a new specialist is a new record, not new code. Agents never call each other: they hand work on by writing state (pipeline stage, memory, a scheduled event) that starts the next agent. The lead coordinates by plan and report.

## One agent or several: the choices and their measured effect
- **Split research, outreach, conversation and delivery.** Each sees only its own sources. Over seeds 1 to 3 the split assembled 1,186,440 context tokens. With every agent given the union of all recipes (one shared view, `ABLATE=single_agent`), the same weeks assembled 3,187,342: **2.69 times as many**. The largest change is the delivery agent, at 228 against 3,110 tokens per step on average. End states were the same in both: 63 of 63 cases ([evals/results/split-vs-single.json](evals/results/split-vs-single.json), [ablate-single_agent.md](evals/results/ablate-single_agent.md)). Because the offline brains decide the same way with more context, this measures cost, not accuracy.
- **One agent where splitting would cost more.** Booking, opt-out, discount asks, the security hand-off and answers stay in the conversation agent: they are decisions about one thread on one context (Yan 2025). A split we did make showed why: outreach and conversation both scheduled follow-ups for one prospect, and the stale one broke a promise (interim scenario S2; 3 messages sent while Ada was away with the fix off). Now each prospect has one follow-up schedule, and the latest write wins.
- **The lead does not write to prospects or read message bodies.** Its context is counts and ids: at most 716 tokens.

## Persistence and recovery
- **Checkpoint:** `state/state.json` (clock, queue, handled ids, orders, plan) is written atomically after every event and every enqueue.
- **Store:** memory (`memory/memory.jsonl`), the pipeline, the approvals queue and the run's registry copy are files.
- **Exactly once:** an event is marked handled only after its handler returns, so a crash re-runs it. Every external effect (send, booking, order) goes through the effects ledger ([src/ledger.js](src/ledger.js)). The ledger records an intent, does the effect, then records done. On a re-run, done returns the stored result. An intent with no done is reconciled with the service by its key (`mail.lookup`, `calendar.lookup`, `order_status`) before anything is redone.
- **Deterministic keys:** keys come from the action itself (`send:<prospect>:<template>:<trigger>`, `order:pilot-<hash of prospect and product>`). Duplicate events are dropped by id, and duplicate reply text by fingerprint.
- **Result:** in the submitted week, 3 injected crashes, 2 effects reconciled, nothing repeated; with reconcile off, the same crashes repeat 2 messages. An approved message is sent only if its text is unchanged, so a price or claim change sends it back to the owner (3 times, after the owner's first edit).

## The Sim Hours operator (the market week)

The market week is not run by the worker above. [src/simhours/](src/simhours/) answers the operator contract v1 over the relay, and [operator.js](src/simhours/operator.js) handles each event with the world's tools. At session start it reads the world, asks the owner's people one at a time for unwritten rules, emails one introduction per lead and makes one brand post citing evidence files. Per event it reuses the conversation agent's reader and injection scanner; approval requests name the lead id, and an order waits for the owner wherever a rule asks. Every world write is keyed by run, action and subject, a repeated event gets its first answer, and `stop` refuses all writes after it. It is one program, not five agents: each event touches one prospect and needs the whole world view, so a split would add hand-offs (not tried, not measured). CLAIMS.md gaps 10 and 19–31 list what it does not do.

## Policy tiers

[src/policy.js](src/policy.js) gives every proposed action a tier before it runs: **act**, **act and tell the owner**, **wait for approval**, **never**, or **defer** (minimum gap, daily cap, capacity). The tool's tier in the agent record is the floor, and live registry rules can only raise it, with one exception: after 3 clean approvals a template drops from approval to act-and-tell (R16), never below a block. The kill switch, opt-out and suppression, and refusing instructions found in a reply are in code as well as in entries, so no registry edit removes them. Approved actions are checked again when they run, so a later opt-out or price change wins, and a reply blocked for its content goes to the owner.

## How a product, rule or agent enters
- **Product:** a JSON entry in `registry/products/` that passes [product.schema.json](registry/schemas/product.schema.json). Every claim's evidence file must exist in the Week 2 repository, and a claim that uses a phrase the owner banned is withheld. The second product (`rules-writeup`, channel `owner_manual`; named `mold-review` in the submitted week's records) went through the same five agents from its entry alone: 4 companies, 1 pilot delivered, 2 calls and 1 decline in the submitted week.
- **Owner rule:** an entry in `registry/rules/` naming a check. A rule using an existing check (`excluded_segment`, `min_gap_days`, ...) needs no code, and reaches every agent whose rule view lists that check. In the submitted week the owner added R17 and changed R4 as entries; both held from the next action. A new kind of check is code in `policy.js`.
- **Agent:** a record in `registry/agents/` with its recipe, tools and triggers. An entry that fails its schema, names a missing parent, or names an unknown agent or owner is excluded and reported, and is never run.
- **Templates and prices:** templates are entries with a status (a new one waits for the owner, R7). Prices live only in the product entry, the single source every message is composed from.
