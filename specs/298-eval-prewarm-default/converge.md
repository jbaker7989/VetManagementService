# Converge for #298

| AC | Requirement | Unit (`test/eval-prewarm-default-298-unit.test.js`) | Integration (`test/eval-prewarm-default-298-integration.test.js`) | End to end (`test/eval-prewarm-default-298-e2e.test.js`) |
| --- | --- | --- | --- | --- |
| AC1 | R1 memory in the guide | n/a | n/a | the doc test: 185 MB per worker, 1.0 GB, 1.6 GB, 1.9 GB, the 200 MB budget |
| AC2 | R2 rule | 1, 2, 4 (16 GB and 15.6 GiB), 10 and 64 CPUs; 6, 4 and 1 GiB hosts; two replays fit a quarter of memory; odd inputs | `prewarmDepth()` unset or empty = `defaultPrewarm(hostResources())` on this host | the CLI with a stubbed host picks 3 (4 vCPU, 16 GB), 1 (2 CPUs) and 0 (4 GiB); the doc states the rule and the value 3 for a 4-vCPU, 16 GB runner |
| AC2 | R2 host reading | `hostResources`: total memory, a cgroup limit, an "unlimited" value, no `constrainedMemory` | `hostResources()` = `availableParallelism()` and the smaller of total and constrained memory | n/a |
| AC2 | R3 overrides | 0, 1, 4 and 8 override on small and large hosts without reading the host; 7 invalid values refused | an explicit `1` forks exactly 1 spare | an explicit 8 on a 4 GiB host reports 8; `9` is refused before any case |
| AC3 | R4 pinned rule | all of the unit tests above | n/a | n/a |
| AC2 | R5 launcher | n/a | real launcher, variable unset: 1 + rule workers forked | n/a |
| AC2 | R6 timing | n/a | n/a | `cases-loaded` carries `prewarm` |

## Evidence

- `evidence/reproduction.log`: on `r25/plan` (`38a166c`), the constant default (4 on every host), no memory in the guide, no depth on the timing line, and the measurement matrix (clarify 1).
- `evidence/red.log` (commit `test: red tests for #298`, `5f1c014`): 3 test files, 0 pass and 3 fail. Each fails to load on the missing `defaultPrewarm`, `WORKER_RSS_MB` and `CONCURRENT_REPLAYS` exports.
- `evidence/green.log`: 9 of 9 pass.
- `evidence/gates.log`: 86 of 86 across the 3 new files and the 13 existing test files of the touched modules; the audit gate passes; `git diff --check` is clean; the mutation (hard-coding 4) turns 2 tests red.

## Changes to tests after the red commit

- `test/eval-worker-pool.test.js` (251 unit): the default assertion passes a stubbed 10-CPU, 16 GiB host (clarify 7). No other change.

## Notes for the validator

- **#297:** if it changes per-worker RSS, re-run `node specs/298-eval-prewarm-default/evidence/measure-memory.mjs <depth> <replays> [busy loops]` and update the guide's figures. Also update `WORKER_RSS_MB` if the median moves well below 200 MB; the doc test checks that the guide states `WORKER_RSS_MB`.
- **#251's e2e** (`warm.load * 2 <= warm.boot`) now runs at the host default. That is 3 on a 4-vCPU CI runner, where it was 4. On a 2-CPU host it would run at depth 1, which may not hide half the start-up (see findings).
