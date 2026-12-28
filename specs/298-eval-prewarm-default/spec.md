# Spec for #298: document eval pre-warm memory and pick a default for small runners

**Issue:** [#298](https://github.com/jbaker7989/VetManagementService/issues/298) (P2, 1 point). Found in round 22 validation, finding V3 (#251's F3).
**Base:** `r25/plan` (`38a166c`). **Branch:** `r25/298-eval-prewarm-default`.

## Problem

Each pre-warmed eval worker uses about 185 MB. One replay peaks at about 0.87 GB with the default pre-warm depth of 4, and at about 1.5 GB with 8. Case 29 runs two replays at once. `docs/devops/eval-suite.md` doesn't say any of this, and the constant default of 4 isn't justified for small runners.

## Acceptance criteria (verbatim)

- **AC1:** `docs/devops/eval-suite.md` states the per-worker and peak memory.
- **AC2:** the default `VET_EVAL_PREWARM` is justified for a 4-vCPU, 16 GB runner, or follows `availableParallelism()`.
- **AC3:** a test pins the rule that picks the default.

## Requirements

- **R1 (AC1):** the guide states the measured per-worker resident memory, the CLI's own, the peak of one replay at depths 0, 2, 4 and 8, and case 29's two-replay peak, with where the numbers come from.
- **R2 (AC2):** with `VET_EVAL_PREWARM` unset or empty, the depth is `min(4, max(1, availableParallelism() - 1))`, lowered (to 0 at the least) so that two concurrent replays stay within a quarter of memory, budgeting 200 MB per worker and 200 MB per CLI. Memory is the smaller of `os.totalmem()` and `process.constrainedMemory()` when that is a real limit. The guide states the rule and its value on a 4-vCPU, 16 GB runner (3).
- **R3 (AC2):** an explicit `VET_EVAL_PREWARM` from 0 to 8 still overrides the rule, without reading the host; anything else is still refused before any case runs.
- **R4 (AC3):** `defaultPrewarm({ cpus, memory })` is a pure, exported function, pinned by unit tests for 1, 2, 4 (4 vCPU and 16 GB), 10 and 64 CPUs and for low-memory hosts.
- **R5:** `prewarmDepth()` and `createEvalLauncher()` with the variable unset use the rule; `createEvalLauncher({ env })` reads the depth from the `env` it is given.
- **R6:** with `VET_EVAL_TIMINGS=1`, the `cases-loaded` line reports the chosen depth as `prewarm` (a number, no content).

## Out of scope

- Worker start-up and per-worker memory itself (#297). If #297 changes the per-worker figure, the validator updates the guide's numbers and, if needed, `WORKER_RSS_MB`.
- Behaviour-digest inputs: none is touched.
