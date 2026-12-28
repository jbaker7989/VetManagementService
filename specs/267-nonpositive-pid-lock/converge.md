# Converge #267

**Branch:** `r22/267-nonpositive-pid-lock`, from `r22/plan` (8aeeea2). **Production change:** `lib/archive/localLock.js` only.

## Result per AC
| AC | Status | Evidence |
| --- | --- | --- |
| AC1 | Met. `pid <= 0` (and any non-safe-integer) is malformed by `validPid` | unit 1 and 3, integration 1, e2e 1 |
| AC2 | Met. An exited child's PID is still reclaimed, and the contender or cycle acquires | unit 2, integration 2, e2e 2 |
| AC3 | Met. Live, remote, no-host, malformed, non-positive and out-of-range records keep their bytes; contenders get `ARCHIVE_LOCKED` | unit 2 and 3, integration 1, e2e 1; the existing #266 protected-record integration test still passes |
| AC4 | Met. 7 new tests: 3 unit, 2 integration with a real child, 2 e2e through `openCheckpoint` and `runArchiveCycle` | `evidence/green.log` |
| AC5 | Met for this worker's scope. Spec, clarify, plan, tasks, checklist, analysis and converge are written; red then green; focused gates run. The full repository gates belong to the round 22 validator | `evidence/red.log`, `green.log`, `gates.log`, `mutation.log` |
| AC6 | Met. No export, return shape, error code or record format change. `validPid` and `provablyDead` are module-private | diff of `lib/archive/localLock.js`; the existing lock and archive tests are 65 passed, 8 skipped (PG), 0 failed |

## Drift from the plan
- **Extra rule.** The plan named `Number.isSafeInteger(pid) && pid > 0`. Reproduction showed a second path to the same defect: PIDs beyond `pid_t` throw `ERR_INVALID_ARG_TYPE`, which the old `alive()` read as dead. Death now requires `ESRCH`. This is stricter and fail-safe, and the mutation check proves the tests cover it.
- **No PostgreSQL container.** No test needed one.
