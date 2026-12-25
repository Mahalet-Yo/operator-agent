# Claims

Each claim this submission makes, the file that backs it, and below it every gap we know of. "Submitted run" means `submitted-s1` (code `b19d393d6b`).

## What we claim

| Claim | File |
|---|---|
| A lead agent and 4 specialists, built as records with inheritance and run by one executor | [registry/agents/](registry/agents/), [src/executor.js](src/executor.js), [ARCHITECTURE.md](ARCHITECTURE.md) |
| Owner, product, agent, rule and template registries with schemas; invalid entries are excluded and reported | [registry/schemas/](registry/schemas/), [src/registry.js](src/registry.js) |
| A second product sold from its entry alone (4 companies: 1 pilot delivered, 2 calls, 1 decline) | [registry/products/rules-writeup.json](registry/products/rules-writeup.json) (id `mold-review` in the submitted week's records), RESULTS.md end-state table |
| OFFER.md and RULES.md generated from the registry and checked against it | `node scripts/gen-docs.mjs --check` |
| A market of 32 companies and 35 people with 10 unusual behaviours, including all 5 the brief names | [market/prospects.json](market/prospects.json), [market/build-market.mjs](market/build-market.mjs), [market/owner-script.json](market/owner-script.json) |
| 32/32 companies end in a state the market allows | RESULTS.md; [runs/submitted/results.json](runs/submitted/results.json) |
| Goal: 16 qualified calls against a target of 6; 3 pilots ordered against 1 (2 through the Factory contract v1 tools, 1 by hand) | same |
| Every claim sent has an evidence file in the Week 2 repository (0 unbacked); no banned phrase sent | RESULTS.md claims table; eval E-R8 |
| Opt-outs: 2 honoured, 0 breaches; 1 person forgotten from memory, suppression kept | eval E-R1, E-R13; [trace line 91](traces/sales-week.jsonl) |
| Owner price change d10 09:00: 0 old prices after it | eval E-S1, E-R5; trace line 368 |
| Exactly once across 3 injected crashes: 2 effects reconciled, 0 repeated sends or orders, 7 duplicate events ignored | RESULTS.md; eval E-S3, E-S6 |
| Kill switch: 0 actions between d12 15:00 and d13 09:00 | [runs/submitted/state/events.jsonl](runs/submitted/state/events.jsonl) lines 5–8; eval E-T5 |
| No context over budget; per-source sizes measured | [CONTEXT.md](CONTEXT.md); [evals/results/v7-context-truncation.json](evals/results/v7-context-truncation.json) |
| The specialist split assembles 2.69× less context than one shared view | [evals/results/split-vs-single.json](evals/results/split-vs-single.json) |
| Evals: 63 cases, pass^5 63/63 at v7; each fixed failure shown failing before | [evals/results/](evals/results/), [FAILURES.md](FAILURES.md) |
| Policy unit tests 21/21; model-merge tests 9/9; budget and model-unavailable tests 18/18; front-door tests 20/20; worker-error test 7/7 | [test/](test/) |
| Memory snapshot each week; 425 entries at the end, 110 superseding | [memory/](memory/) |
| No message left the sandbox: every address sent to ends in `sandbox.local`; the sandbox refused 0 | [runs/submitted/sandbox/](runs/submitted/sandbox/); eval E-R2 |

## Gaps we know of
1. **The market and the agent were written by the same hands.** The offline reply classifier was written knowing the personas' phrasing, so 32/32 and 63/63 overstate what the system would do against messages it was not written for. The evals catch regressions; they do not show it generalises.
2. **The market replies far more than a real one.** Week 1 saw 22 replies from 26 contacts. The goal was beaten 16 to 6 and was never at risk, so the at-risk branch (raise the daily batch, warn the owner) **never ran in the submitted week**. It has no eval case either.
3. **No hosted model was used in the sales week. The model reader was tested alone, on 31 replies we wrote.** The setup: [src/model.js](src/model.js), `nvidia/nemotron-3.5-lightning-30b-a3b` on NVIDIA's free tier, thinking off.
   - **v9:** 18/31 ([v9 baseline](evals/results/model-reader-2026-12-25-v9-baseline.md)).
   - **v10 (defined intents, both readers merged):** 28/31 and 29/31 in two runs ([r1](evals/results/model-reader-2026-12-25-v10-r1.md), [r2](evals/results/model-reader-2026-12-25-v10-r2.md)), against 20/31 for the offline rules.
   - **Held out:** on the 10 replies written before the change, 9/10 in both runs, against 6/10 for the offline rules.
   - **Still missed:** a referral that names a colleague without a phrase like "talk to" (U03, H03), read as "later".
   - **Live connection on v16:** 2 calls through the agent's reader with the conversation agent record v4, both answered by the model and read correctly (an opt-out; a price question about the stack), 1.4 and 1.6 s, 542/63 and 543/63 tokens; NVIDIA again sent no cost, so each call recorded $0 estimated from tokens ([live-check-2026-12-25.json](evals/results/live-check-2026-12-25.json)). Two calls show the connection works; they are not a measure of accuracy.
   - **Run-to-run variation:** results vary at temperature 0. Our market's replies scored 9/12 on 2026-12-24 and 7/12 on 2026-12-25 with the same v9 code.
   - **Other models:** the four alternatives tried on NVIDIA's free tier were either not available to our key (Nemotron 3 Ultra, Gemma 3 12B: HTTP 404) or slower than the 20 s timeout (Qwen 4 35B, Inkling 2 Small). Files are in [evals/results/](evals/results/), `model-reader-2026-12-25-*`.
   - **Limits:** the model saw only the agent's instructions and the reply, not the full context a run assembles. All 31 replies were written by us. The $0 cost is the offline brains' and the free tier's. The owner's cost cap ($0.50 a day) was never tested against real spend. NVIDIA's free tier reports tokens but no cost (30 of 31 calls in the trial had no `usage.cost`), so from v15 the cost is estimated from tokens at the agent record's price per 1k tokens, which is $0 for the free tier: the dollar caps therefore cannot fill on it, and the daily model-token cap (60,000 for the conversation agent) is what bounds model use. The caps are tested with a mocked endpoint ([test/budget.test.mjs](test/budget.test.mjs)), not in a live week.
4. **The offline brains ignore context they don't use.** So the single-agent comparison measures context cost only, not whether one agent with everything in view decides worse.
5. **Two bugs fixed before v1 froze have no before-result.** Keep-out refused colleague addresses; the trust counter double-counted. Their cases pass from v1 on; the failing runs were overwritten.
6. **Ablations ran on v2 code** (single_agent on v4), not on the final v7. v3's eval runs straddled the v4 policy fix, so v3's 63/63 is for mixed code.
7. **Two figures were found from runs kept outside the repository** (`%LOCALAPPDATA%\operator-agent-runs`) and copied into small files: v4/v5 delivery steps and v5/v6 owner reports. The v6→v7 thread fix was found by reading code, and is not counted per message. The stall of one run (~43 minutes) was seen in the terminal only.
8. **The mail sandbox keeps the forgotten person's address and messages** in its sent-mail log ([runs/submitted/sandbox/](runs/submitted/sandbox/)). Our memory's values are redacted (eval E-R13), but the service's record is not. The prospect id `p-ashgrove-hana` also contains her first name, and stays as a key in memory, the pipeline and the trace. The person is invented; with real people, ids would need to be opaque.
9. **An owner edit re-queues messages approved before it** (3 extra approvals on day 0, trace lines 13–15).
10. **The Sim Hours operator front door makes no world writes yet.** The interim world and four scenarios are in Sim Hours (graded 69). [src/simhours/](src/simhours/) implements the operator contract v1 over the relay and passes Sim Hours' health and contract checks (10/10 rules, 2026-12-24). It does not yet map the market's events onto the agent: the market's tool names are unknown until the practice run. The Factory contract v1 orders went to a mock that follows the Week 2 front door's required fields ([src/services/factory.js](src/services/factory.js)); the real client (`FACTORY_URL`) is written but was not run against a live factory.
11. **Prices are placeholders** ($400 per accepted change, pilot of 5 for $1,500; $450 and $1,750 after the owner's change). The owner has not confirmed them.
12. **Evidence links point at the Week 2 repository's `main` branch** (`Mahalet-Yo/halden-trail-delivery-harness`). The cited files are committed there and the local branch matches `origin/main`, but if the branch moves, the links follow it.
13. **Git history starts on 2026-12-24, after v7.** Versions v1–v7 are identified only by the hash of `src/`, `registry/` and `market/` recorded in each run (`code_hash`), not by commits.
14. **Every bug in FAILURES.md was found by our own evals, tests or trace reading.** None came from an outside reviewer or a real prospect.
15. **The sales week is one seed.** The evals run 5 seeds, but the seeds change little: goal and end states are the same in every run (16 calls, 32/32), so they test the faults' timing more than variety in the market.
16. **The Sim Hours scenarios' faults are our re-creation, written by the same hands as the agent.** `INTERIM_FAULTS=1` reproduces each scenario's mechanism (a late confirmation, a permanent send error, a withdrawn discount) in our sandbox. It does not reproduce the scenarios' release bugs, which were in components our design does not have. Three of the four cases pass on unfixed v7. Only E-I3 (silent dead letters) had a failing before-result. E-I4 has no failing before-result at all.
17. **The submitted sales week (v7) sent 17 booking confirmations with no day or time.** The figures in RESULTS.md part 3 are from that v7 run and were not regenerated on v8. The bug is fixed in v8 (E-T7).
18. **Only one keep-out item is checked at run time.** Each agent record lists what its context must keep out (for example `message_bodies` and `prospect_personal_details` for the lead, `sales_conversation` for delivery). The context builder checks only `other_prospects`: no other prospect's address may appear in a prospect-facing context ([src/context.js](src/context.js), lines 118–123; eval E-T2). The other items are kept out by construction, because an agent receives only the sources its recipe names (the lead sees stages, prospect ids and approval ids, never addresses or message bodies). A new source added to a recipe that carried such data would not be caught by any check.
19. **After a restart, the Sim Hours front door cannot write to the world until a new session starts.** The world token is kept only in memory, never on disk ([src/simhours/session.js](src/simhours/session.js)). From v16 a restarted process still knows the open run, whether it was stopped, and its event count, and it refuses world writes (`no_session`) rather than acting without a token ([test/frontdoor.test.mjs](test/frontdoor.test.mjs)). Whether Sim Hours sends a new `start_session` after an operator restart is not known. The `working` status is not exercised: in phase 1 every event finishes at once.

## Note to the owner

What this run supports: the agents keep to your rules under crashes, outages, duplicates, a hidden instruction and a mid-week price change. They ask before money or new wording goes out, and stop when you say stop.

What it does not support: how many calls a real market would give you, or what a model-backed week costs. Before any real use:
- confirm the prices;
- run the week with a hosted model under your cost cap;
- read its traces for replies the offline rules never saw.
