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
| The interim Sim Hours world | [interim/WORLD.md](interim/WORLD.md) |

## Run it

Node 20 or later, no npm dependencies.

```
node sim/run-week.js --seed 1                 # one sales week (28 simulated days) with every fault on: ~15 s
node sim/run-week.js --seed 1 --no-faults     # the same week without crashes, outages or duplicates
node scripts/report.mjs <runDir> --md         # end state per prospect and the week's figures
node evals/run-evals.mjs --version v2 --k 5   # k seeded weeks, every eval case scored, pass^k
ABLATE=reconcile node evals/run-evals.mjs --version ablate-reconcile --k 3   # switch one guard off
node scripts/gen-docs.mjs [--check]           # regenerate (or check) OFFER.md and RULES.md from the registry
node scripts/export-run.mjs <runDir>          # copy a run's traces, memory and records into this repository
node src/cli.js status|kill|resume <runDir>   # inspect a run, or stop and resume it
```

Run folders are written to `%LOCALAPPDATA%\operator-agent-runs` (or `$RUNS_DIR`), outside the repository. The submitted sales week is copied into [traces/](traces/), [memory/](memory/) and [runs/submitted/](runs/submitted/).

### Settings
| Variable | Effect |
|---|---|
| `MODEL_MODE=llm` with `NVIDIA_API_KEY` or `OPENROUTER_API_KEY` | The conversation agent reads replies with a model (the model named in its record). Composition and policy stay in code. The default is offline. |
| `ABLATE=a,b` | Switch guards off to measure them: `ledger`, `reconcile`, `single_schedule`, `injection`, `price_snapshot`, `price`, `event_dedupe`, `stable_order_id`, `commitments_from_memory`, `optout`, `claims` |
| `FACTORY_URL`, `FACTORY_TOKEN` | Send pilot orders to a real Factory contract v1 front door (for example the Week 2 harness) instead of the sandbox mock |
| `WEEK2_REPO` | Path of the Week 2 repository whose files back the claims (default `../../Week 2/Interim the Halden Trail run`) |
| `RUNS_DIR` | Where run folders go |

## Framework and models

There is no agent framework. The executor loop, registries, memory, ledger, policy and context assembly are about 1,500 lines of our own JavaScript in [src/](src/). The patterns come from published designs:
- agents as records run by one executor (ADK Agent Config, LangGraph assistants);
- checkpoint plus store (LangGraph persistence);
- context recipes, compaction and the file system as memory (Anthropic context engineering 2025, Manus 2025);
- policy tiers (Dealroom 2026, CellCog 2026);
- pass^k (τ-bench 2024).

**Models.** By default each agent's "model" is a deterministic decision function (`offline-rules-v1`, [src/brains.js](src/brains.js)) that reads only the context the executor assembled for it. The submitted sales week ran on these, so its model cost is $0. With `MODEL_MODE=llm`, the conversation agent reads replies with the model named in its record (`nvidia/nemotron-3.5-lightning-30b`), and opt-out or forget requests seen by either reader are honoured. The LLM path has not been run on the sales week; see CLAIMS.md.

## Credits

All code in this repository was written for this project with Claude Code. Nothing was copied from other projects. The ideas we used are credited above, and the references are listed in the course brief. The Week 2 harness it sells is our own earlier work ([halden-trail-delivery-harness](https://github.com/Mahalet-Yo/halden-trail-delivery-harness)). The market's companies and people are invented.

## Layout
```
registry/   schemas/ and entries: owner/, products/, agents/, rules/, templates/
src/        executor, worker, context, policy, memory, ledger, registry, brains, lead, compose, model, services/
market/     simulated prospects (prospects.json, built by build-market.mjs), simulator, owner script and simulated owner
sim/        run-week.js: the driver that injects faults and restarts the worker
evals/      cases.json, checks.mjs, run-evals.mjs, results/ (one file per version)
scripts/    report, gen-docs, export-run
traces/ memory/ runs/submitted/   the submitted sales week
interim/    the Sim Hours world
```
