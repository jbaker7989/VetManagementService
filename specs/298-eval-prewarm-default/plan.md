# Plan for #298

1. Reproduce on `r25/plan` and measure RSS at depths 0, 2, 4 and 8, with one and two replays, quiet and under contention (`evidence/`).
2. `lib/eval/workerPool.js` (#298 owns `prewarmDepth` and the default): replace `DEFAULT_PREWARM` with `defaultPrewarm({ cpus, memory })`, `hostResources()` and the exported budget constants (`PREWARM_CPU_CAP`, `WORKER_RSS_MB`, `REPLAY_BASE_RSS_MB`, `CONCURRENT_REPLAYS`, `MEMORY_SHARE`). `prewarmDepth({ env, resources })` uses the rule only when the variable is unset or empty.
3. `lib/eval/runner.js`: `createEvalLauncher({ env })` derives its default depth from that `env` (one-line change to a default parameter).
4. `lib/eval/timings.js` and `scripts/eval.js`: `prewarm` becomes an allowed numeric timing field, reported on `cases-loaded`.
5. `docs/devops/eval-suite.md`: a memory and default-depth paragraph, and the old "(default 4" wording is replaced.
6. Tests: unit (rule, host reading, overrides), integration (`prewarmDepth` and real launcher spawn counts), e2e (CLI with a stubbed host reports the depth; the doc check).

Worker start-up (#297's area) is not touched, and neither is any digest input.
