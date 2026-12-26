# Clarification record: #233

Questions resolved from the issue, the round-15 plan, the #217 precedent and the gate's public interface. None needed the coordinator.

| # | Question | Decision | Basis |
| --- | --- | --- | --- |
| Q1 | Which expiry path does "controlled expiry clock" drive: the gate's in-process timer or the durable sweep? | Both, each deterministically. The integration test drives the in-process timer (the path the old test used) through node:test mock timers for `setTimeout` only, moved in lockstep with the gate's injected `now`. The unit and e2e tests also drive the sweep (`sweepExpired`, the server's recovery path) on the injected `now` alone. | AC1 ("use the gate's injected `now` where supported"); the gate has no timer injection, so mock timers are the only way to control its timer without touching `lib/`. |
| Q2 | What is the "proposal recorded" barrier? | The harness wraps `workflow.proposal` to signal each proposal id after its proposal event commits, then awaits the gate's public `whenRecorded(id)` (the stored row is decidable). It does not pass `trace.onRecorded`, which would change the gate's recording-failure behaviour. | Gate interface; #217 used `whenRecorded`. |
| Q3 | What is the "decision made" barrier? | The gate's public `onSettled` listener (the terminal is recorded and delivered) plus `whenSettled(id)`, and the boolean result of `approve`/`reject`/`cancel`. | Gate interface. |
| Q4 | Where is the pending state? | The integration and e2e tests use `createDurableState` over the test store's real SQLite authority (`temp.store.authority`) on the injected clock, so pending rows, terminals and records are all in SQLite. The old test used the default memory state. | I2 "real SQLite authority". |
| Q5 | Does the e2e need PostgreSQL? | No. The issue names SQLite; the PostgreSQL deadline path was #217's scope. The full suite still runs with a disposable PostgreSQL 16. | Issue and plan. |
| Q6 | What does "delayed observation" mean concretely? | `evidence/delay-observation.mjs`, a `--import` preload that fires the first N real timers of 10 ms or less at 400 ms (N=1 matches the issue's reproduction; `all` delays every one). | Issue evidence. |
| Q7 | What load for the repeat run? | 12 `node -e 'for(;;){}'` busy loops on a 10-CPU host for the whole run, one fresh `node --test` process per trial, 150 trials plain and 100 trials with the preload delaying every short timer. | AC3 (at least 100). |
