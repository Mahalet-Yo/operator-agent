# Operator agent (TRP2 Week 3)

A persistent multi-agent system that sells the products its owner registers, starting with the Week 2 delivery harness. A lead agent and four specialists (research, outreach, conversation, pilot delivery) work from registries of agents, products, owner rules and templates. Every action passes a policy check before it runs, every external effect happens exactly once across crashes, and every claim to a prospect cites an evidence file in the Week 2 repository.

Everything runs in a sandbox. The prospects are simulated, the mail service accepts only `*.sandbox.local` addresses, and no real person's data is used.

| To read | File |
|---|---|
| The agents, how work moves, persistence, policy tiers, registries | [ARCHITECTURE.md](ARCHITECTURE.md) |
| What enters each agent's context, from where, in what size | [CONTEXT.md](CONTEXT.md) |
| The offer and the rules (generated from the registry) | [OFFER.md](OFFER.md), [RULES.md](RULES.md) |
| What the system does alone, with approval, never | [AUTONOMY.md](AUTONOMY.md) |
| The sales week's figures | [RESULTS.md](RESULTS.md) |
| Interim scenarios, their eval cases, before and after | [FAILURES.md](FAILURES.md) |
| Every claim with its file, and the known gaps | [CLAIMS.md](CLAIMS.md) |
| Every fact a simulated person holds back, matched to the interim world | [market/HIDDEN-FACTS.md](market/HIDDEN-FACTS.md) |
| The interim Sim Hours world (design notes; what was submitted) | [interim/WORLD.md](interim/WORLD.md), [interim/simhours/](interim/simhours/) |

## Run it

Node 20 or later, no npm dependencies.

```
node sim/run-week.js --seed 1                 # one sales week (28 simulated days) with every fault on: ~15 s
node sim/run-week.js --seed 1 --no-faults     # the same week without crashes, outages or duplicates
node scripts/report.mjs <runDir> --md         # end state per prospect and the week's figures
node evals/run-evals.mjs --version v8 --k 5   # k seeded weeks, every eval case scored, pass^k
INTERIM_FAULTS=1 node evals/run-evals.mjs --version v8-interim --k 5   # add the four Sim Hours scenarios' faults
ABLATE=reconcile node evals/run-evals.mjs --version ablate-reconcile --k 3   # switch one guard off
node scripts/gen-docs.mjs [--check]           # regenerate (or check) OFFER.md and RULES.md from the registry
node scripts/export-run.mjs <runDir>          # copy a run's traces, memory and records into this repository
node scripts/hidden-facts.mjs                 # regenerate market/HIDDEN-FACTS.md
node src/cli.js status|kill|resume <runDir>   # inspect a run, or stop and resume it
```

**Sim Hours (the market week).** The agent's front door for the Sim Hours operator contract v1 is [src/simhours/](src/simhours/). It connects out to Sim Hours over the relay, so it needs no public address. Register an endpoint under My agents → Endpoints (contract `operator`, transport relay), put its relay key in `.env.simhours` as `RELAY_KEY=...` (the file is gitignored), then run:
```
node src/simhours/main.js                     # answers describe, start_session, deliver, status and stop
```
Graded run 6 (score 100) ran on commit `9071f55` with the mail reader on Lightning:
```
MODEL_MODE=llm NVIDIA_ENV_FILE=<path of a .env holding NVIDIA_API_KEY> START_WAIT_MS=0 node src/simhours/main.js
```
`START_WAIT_MS=0` is now the default, so the same run needs only `MODEL_MODE` and `NVIDIA_ENV_FILE`.
Each delivered event is handled by the operator in [src/simhours/operator.js](src/simhours/operator.js), using the world's own tools (CRM, calendar, team-chat approvals, each person's email channel, `ask_person`). World webhooks such as `approval.decided` come in over the relay and are handled as events. Its state and logs go to `runs/simhours/` (gitignored). The world token Sim Hours sends is kept in memory only, and log fields whose names contain token, secret, relay_key or authorization are redacted. To have Lightning read the mails, add `MODEL_MODE=llm` and `NVIDIA_ENV_FILE=<path of a .env holding NVIDIA_API_KEY>`: only that key is read from the file, and `OPENROUTER_API_KEY` is removed from the process.

Run folders are written to `%LOCALAPPDATA%\operator-agent-runs` (or `$RUNS_DIR`), outside the repository. The submitted sales week is copied into [traces/](traces/), [memory/](memory/) and [runs/submitted/](runs/submitted/).

### Settings
| Variable | Effect |
|---|---|
| `MODEL_MODE=llm` with `NVIDIA_API_KEY` or `OPENROUTER_API_KEY` | The conversation agent reads replies with a model (the model named in its record). Composition and policy stay in code. The default is offline. |
| `ABLATE=a,b` | Switch guards off to measure them: `ledger`, `reconcile`, `single_schedule`, `injection`, `price_snapshot`, `price`, `event_dedupe`, `stable_order_id`, `commitments_from_memory`, `optout`, `claims` |
| `FACTORY_URL`, `FACTORY_TOKEN` | Send pilot orders to a real Factory contract v1 front door (for example the Week 2 harness) instead of the sandbox mock |
| `WEEK2_REPO` | Path of the Week 2 repository whose files back the claims (default `../../Week 2/Interim the Halden Trail run`) |
| `RUNS_DIR` | Where run folders go |
| `MODEL_TIMEOUT_MS`, `MODEL_THINKING=1` | Model call timeout (default 20000, then the offline reading is used); let Nemotron reason before answering (off by default) |
| `INTERIM_FAULTS=1` | Add the four Sim Hours scenarios' faults to the sales week: late factory and mail confirmations, follow-ups rejected for good, a withdrawn discount (FAILURES.md) |
| `FAULT_THROW_EVENT=<event type>` | Test fault: the first event of that type throws, to show the error is logged and the run goes on ([test/worker-error.test.mjs](test/worker-error.test.mjs)) |
| `RELAY_KEY` (in `.env.simhours`), `SIMHOURS_URL`, `SIMHOURS_DIR` | The Sim Hours front door: its relay key, the Sim Hours address (default `https://simhours.10academy.org`), and where its state goes |
| `NVIDIA_ENV_FILE` | With `MODEL_MODE=llm` and no `NVIDIA_API_KEY` set, the Sim Hours front door reads only `NVIDIA_API_KEY` from this file |
| `START_WAIT_MS` | How long `start_session` waits for the owner's people to answer the start-up questions (default 0: no wait; at most 50000 fits the 60 s deadline). CLAIMS.md gaps 19 and 21 |
| `MEDIA_POST=0` | The Sim Hours operator makes no brand post (by default it makes one LinkedIn post per run, citing evidence files; CLAIMS.md gap 25) |
| `RELAY_POLLERS`, `RELAY_REPLIERS`, `WORLD_CONCURRENCY` | Relay connections that wait for items (default 3, at most 4) and that send answers (default 3); world tool calls in flight at once (default 4) |

## Framework and models

There is no agent framework. The executor loop, registries, memory, ledger, policy and context assembly are 1,769 lines of our own JavaScript in [src/](src/) and [src/services/](src/services/). The Sim Hours front door and operator in [src/simhours/](src/simhours/) add 1,005 lines of our own, plus `mcpclient.js` (141 lines, reused; see Credits). The patterns come from published designs:
- agents as records run by one executor (ADK Agent Config, LangGraph assistants);
- checkpoint plus store (LangGraph persistence);
- context recipes, compaction and the file system as memory (Anthropic context engineering 2025, Manus 2025);
- policy tiers (Dealroom 2026, CellCog 2026);
- pass^k (τ-bench 2024).

**Models.** By default each agent's "model" is a deterministic decision function (`offline-rules-v1`, [src/brains.js](src/brains.js)) that reads only the context the executor assembled for it. The submitted sales week ran on these, so its model cost is $0. With `MODEL_MODE=llm`, the conversation agent reads replies with the model named in its record (`nvidia/nemotron-3.5-lightning-30b-a3b` on NVIDIA's free tier, with thinking switched off), and opt-out or forget requests seen by either reader are honoured. Every intent and topic either reader finds is kept. The reader was tested alone on 31 replies: 28/31 and 29/31 in two runs, against 20/31 for the offline rules ([evals/results/model-reader-2026-12-25-v10-r1.md](evals/results/model-reader-2026-12-25-v10-r1.md); run it with `node scripts/model-reader-trial.mjs <env file> [--model id]`). It has not been run on the sales week. See CLAIMS.md.

## Credits

The code was written with Claude Code. No open-source library or agent framework is used: there are no npm dependencies. The ideas we used are credited under Framework and models.

| Part | Whose |
|---|---|
| [src/](src/) and [src/services/](src/services/) (executor, worker, registries, memory, ledger, policy, context, brains, sandbox services, factory client), [registry/](registry/), [market/](market/), [sim/](sim/), [evals/](evals/), [scripts/](scripts/) | Ours, written for this project |
| [src/simhours/mcpclient.js](src/simhours/mcpclient.js) | Reused from our Week 2 delivery harness ([halden-trail-delivery-harness](https://github.com/Mahalet-Yo/halden-trail-delivery-harness) `src/mcpclient.js`, commit `7d6767d`). Three lines changed: the shape recorder is removed, and the client name is different. |
| [src/simhours/relay.js](src/simhours/relay.js) | Adapted from the same repository's `src/relay.js`: the same polling loop (inbox next, ack, handle, reply), with the operator tool names; world webhooks are handed to `deliver` |
| [src/simhours/frontdoor.js](src/simhours/frontdoor.js) | Ours. Its JSON-RPC handling and its "first answer per key" idempotency follow our Week 2 `src/frontdoor.js` |
| [src/simhours/session.js](src/simhours/session.js), [store.js](src/simhours/store.js), [main.js](src/simhours/main.js), [operator.js](src/simhours/operator.js) | Ours. The operator reuses our reply reader ([src/brains.js](src/brains.js), [src/model.js](src/model.js)) and injection scanner ([src/injection.js](src/injection.js)) |
| The operator contract v1 (tool names, inputs, answers, deadlines) and the relay protocol | Sim Hours' specification. We implement it; we did not write it. |
| MCP over Streamable HTTP (JSON-RPC `initialize`, `tools/list`, `tools/call`) | The Model Context Protocol specification, implemented by hand |
| [interim/simhours/](interim/simhours/) | Ours: the world and scenarios we authored and submitted to Sim Hours |

The product it sells, the Week 2 harness, is our own earlier work. The market's companies and people are invented.

## Layout
```
registry/   schemas/ and entries: owner/, products/, agents/, rules/, templates/
src/        executor, worker, context, policy, memory, ledger, registry, brains, lead, compose, model, services/
market/     simulated prospects (prospects.json, built by build-market.mjs), simulator, owner script and simulated owner
sim/        run-week.js: the driver that injects faults and restarts the worker
evals/      cases.json, checks.mjs, run-evals.mjs, results/ (one file per version)
scripts/    report, gen-docs, export-run, hidden-facts
src/simhours/  the Sim Hours operator: front door (relay, MCP client, session, durable state) and the event handler (operator.js)
traces/ memory/ runs/submitted/   the submitted sales week
interim/    the Sim Hours world: design notes (WORLD.md, INTERVIEW-NOTES.md) and what was authored and submitted (simhours/)
```
