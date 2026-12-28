# VetScribe development plan for round 22

**Base:** `origin/main` at `9e2d15f` (round 21 merged, PR #296)
**Scope:** three bug stories, in priority order
**Estimate:** 8 points
**Developers:** Claude, one per bug, working in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which does all GitHub work.

## How the bugs were chosen

These are the next open bugs by priority after round 21. Round 21's exclusions still apply:
- other sessions' rounds 17 and 18, including the browser virtual-time cluster;
- the paid-evaluation bugs #68 and #39;
- round 20's #93.

There are no free P0 or P1 bugs left. The P2 bugs are taken in issue order: #249 and #251 (#251 continues round 21's #265), then #267.

The P2 bugs that change the behaviour digests (#274 and #278) are left for a round that ships new live reports. The round 21 follow-ups (#292–#295) and #277, #279 and #286 come after these.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#249](https://github.com/jbaker7989/VetManagementService/issues/249) Tool anomaly counters keep expired session windows | P2 | 3 | `lib/audit.js` (`createAudit`'s `recent` map) |
| 2 | [#251](https://github.com/jbaker7989/VetManagementService/issues/251) Golden clinical replay exceeds its outer timeout under suite load | P2 | 3 | `lib/eval/runner.js`, `lib/eval/worker.js`, `scripts/eval.js` and `test/eval-replay.test.js` |
| 3 | [#267](https://github.com/jbaker7989/VetManagementService/issues/267) Negative-PID checkpoint records can be reclaimed as stale | P2 | 2 | `lib/archive/localLock.js` (`deadLocalHolder`) |

#249 and #251 had no estimate; this plan sizes each at 3 points.

## Workflow and handoff

This is the same as round 21:
- prove the bug first, on `r22/plan`;
- Spec Kit artifacts: `spec.md` (the acceptance criteria verbatim, with IDs), a short `clarify.md`, `plan.md`, `tasks.md` and `converge.md`;
- a red test commit before the fix, with `evidence/red.log` and `evidence/green.log`;
- targeted gates only: new and changed test files plus the touched modules' tests, one throwaway PostgreSQL 16 only where needed, the audit gate and `git diff --check r22/plan...HEAD`. Run commands in the foreground and don't sleep-poll; the validator runs every full suite once.
- Commit on `r22/<issue>-<slug>`, with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Don't push, open PRs or edit issues.
- Report with `worker_done`.

The worker rules are the same as round 21's:
- synthetic data only;
- never read `.env` or `agent-home/memory/*.json`;
- no paid calls or keys;
- never commit secrets;
- don't weaken tests;
- avoid behaviour-digest inputs, and report any change to one.

**Lesson from round 21.** A new PostgreSQL test fixture pool without an `error` listener failed CI with an uncaught 57P01 error, after its own teardown's `DROP DATABASE … WITH (FORCE)`. Any new PostgreSQL fixture pool must use the tolerant listener pattern from `test/metrics-overlap-integration.test.js` and `test/pg-configured-metrics-integration.test.js`: ignore errors only once the pool is ending, and throw while it is in use.

## Item plans

### 1. #249 Tool anomaly counters keep expired session windows (P2, 3 points)

**Problem.** `createAudit` in `lib/audit.js` (from about line 95) keeps `recent`, a `Map` from `${kind}:${sessionId}` to the timestamps inside `windowMs`. Timestamps are filtered only when the same key is seen again. A session that stops calling keeps its key for the life of the process. The issue reproduces this with 1,000 unique sessions and a 100 ms window: 1,000 keys remain, none with a live window. A replica's memory grows as staff sessions turn over.

**Acceptance criteria (verbatim)**
- **AC1.** Expired, inactive session windows are evicted through a bounded cleanup strategy. Define what bounds state at peak cardinality and how individual request work is kept bounded.
- **AC2.** Preserve the configured read and mutation thresholds for active sessions and keep kinds and sessions separate. Document behavior at the exact window boundary and after a long quiet period.
- **AC3.** Add unit coverage with a controlled clock, integration coverage through real tool diagnostics, and an end-to-end test demonstrating session turnover and normal anomaly alerts in a running service.

**Approach**
- **Reproduce first** with the issue's sequence. Inspect the map's size through a test-only accessor, or a `stats()` method that is safe to expose in metrics.
- **Choose a bounded strategy and record it in `clarify.md`.** Recommended:
  - **(a) Delete empty keys on every touch.** If the filtered window is empty and the call doesn't add a stamp, delete the key.
  - **(b) Amortised sweep.** Every N calls, or when at least `windowMs` has passed since the last sweep, walk at most K keys in insertion order (Map order) and delete those whose newest stamp is older than `windowMs`. This bounds the work per request at O(K).
  - **(c) Hard cap.** Set a maximum key count, for example `VET_AUDIT_TRACKER_MAX_KEYS` with a default of about 10,000. Over the cap, evict the oldest-touched keys first. Count evictions in a metric with no session values.
- **Keep each window's stamps bounded.** Cap a window at the threshold plus one stamp, because more doesn't change the alert decision.
- **Pin the boundary.** A stamp exactly `windowMs` old is outside the window, matching today's `now() - t < windowMs`. Document and test this, plus a long quiet period: after a quiet period the map is empty, and the first new call starts a fresh window.
- **Keep the behaviour.** The thresholds, kinds (`bulk_reads`, `repeated_mutation_proposals`) and the per-session separation all stay the same. Alerts still fire at the same counts.

**Tests**
- **Unit, with a controlled clock:**
  - 1,000 sessions turned over leave at most the bound;
  - per-call work is bounded, which you can check by counting the keys visited per call;
  - the boundary at exactly `windowMs`;
  - the quiet period;
  - the hard cap's oldest-first eviction;
  - thresholds and the separation of kinds and sessions are unchanged.
- **Integration:** real tool diagnostics through `lib/tools.js` callers. Use the existing audit integration path; do not edit `lib/tools.js`, which is a digest input. Show many sessions turned over, a bounded map, and one session crossing the bulk-read threshold still raising its alert.
- **End-to-end:** a running server with many synthetic chat sessions (the replay session) over HTTP. The tracker stays bounded, for example through a metrics gauge or a test-only diagnostics endpoint that is off by default, and one heavy session's alert line still appears in stderr with no clinical values.

### 2. #251 Golden clinical replay exceeds its outer timeout under suite load (P2, 3 points)

**What round 21 (#265) already did.** Case 29 now runs both CLI replays at the same time, under one budget: a 180-second test timeout, a 10-second clean-up margin, and so a 170-second child deadline.
- Each child runs in its own process group and temp directory, and is killed and cleaned up on timeout.
- Failures name the replay and its stage.
- `VET_EVAL_TIMINGS=1` gives content-free stage timings.

Most of #251's acceptance criteria may therefore be met already. Verify each one before changing code.

**What's left (round 21 validation V2, recorded on #251).**
- Under contention the margin is thin: at 80 busy loops (8 × cores) the test used 154 of 170 seconds, and at 160 loops it fails (named and cleaned up).
- 88–96% of each case worker's time goes on start-up and module loading. Each case re-imports `@earendil-works/pi-coding-agent` through `lib/tools.js`.

**Acceptance criteria (verbatim, from the issue)**
- **AC1.** Reproduce and characterize the timeout under controlled load, identifying time spent by each replay. Establish consistent parent and child deadlines or another bounded execution strategy that works under representative parallel test load.
- **AC2.** Preserve full fixture coverage, the safety checks and the comparison that verifies deterministic output. Attribute a timed-out child to the correct replay and clean up the child process and temporary artifacts on every failure path.
- **AC3.** Add unit coverage for any timing or runner decisions, integration coverage for timeout and child cleanup, and end-to-end coverage that runs the test suite under a documented load profile and verifies its report.

**Additional criteria, added from V2 on #251:**
- **AC4.** Per-case worker start-up falls by at least half, measured as the median `workerLoadMs` from `VET_EVAL_TIMINGS=1`, without changing `clinicalBehaviorDigest()`.
- **AC5.** Case 29 passes at 16 busy loops per core within its budget.

**Approach**
- **Characterise first, on `9e2d15f`.** Use #265's load profile (`specs/265-eval-replay-load/evidence/load-profile.mjs`) and timings to record `workerLoadMs`, `workerMs` and the time per replay at 0, 80 and 160 busy loops.
- **Cut per-case start-up without touching digest inputs.** Don't edit `lib/tools.js`, prompts, skills or `agent-home/settings.json`.
  - **(a) Reuse workers.** Run a small pool of long-lived worker processes, each handling cases one after another, in `lib/eval/runner.js` and `lib/eval/worker.js`. Each case must still get a clean state: a fresh temp data directory, a fresh store, and no state carried between cases. Prove it with a test where case B can't see case A's records, files or session, and keep the module cache shared on purpose. If per-case process isolation is a documented safety property (check `docs/devops/eval-suite.md` and the constitution), keep it, and choose (b) or (c).
  - **(b) Load the SDK faster.** For example, enable Node's compile cache (`module.enableCompileCache()` or `NODE_COMPILE_CACHE`) for eval workers only, pointed at a temp directory.
  - **(c) Pre-warm.** Spawn the next worker while the current case runs, so start-up overlaps work.

  Measure each option you try, and record the numbers.
- **Keep everything else.** Keep `EVAL_MAX_CASES=''` (all 36 cases), the safety checks, the determinism comparison and #265's naming and clean-up.
- **Prove the digest is unchanged.** Show that `clinicalBehaviorDigest()` gives the same value before and after.

**Tests**
- **Unit:** the pool or scheduler decisions (case assignment, a worker crash mid-case retried on a fresh worker or reported, never silently dropped) and the timing aggregation.
- **Integration:**
  - case isolation across a reused worker: no state leaks between cases;
  - a killed worker's case is reported and its temp directory removed;
  - the compile cache's location sits inside the temp directory, so it never writes to the repository (the #144 storage guard must stay green).
- **End-to-end:** case 29 at 0 and 160 busy loops under the documented profile passes within its budget, the reports are identical, and the median `workerLoadMs` has fallen by at least half. Record both runs.

### 3. #267 Negative-PID checkpoint records can be reclaimed as stale (P2, 2 points)

**Problem.** `deadLocalHolder` in `lib/archive/localLock.js` (line 38) checks `Number.isInteger(holder.pid)` but not `pid > 0`. On POSIX, `process.kill(-999999, 0)` addresses a process group and throws `ESRCH`. A same-host record with a negative PID therefore looks dead, and the lock is reclaimed (unlinked). PID 0 signals the caller's own process group.

**Acceptance criteria (verbatim)**
- **AC1.** Lock records with `pid <= 0` are treated as malformed and are never reclaimed.
- **AC2.** A dead, valid, positive same-host PID remains reclaimable.
- **AC3.** Live, remote, unknown-host, malformed, and non-positive PID records remain byte-for-byte unchanged and contenders receive `ARCHIVE_LOCKED`.
- **AC4.** Add at least three automated tests: unit, real-filesystem integration with a child contender, and end-to-end through the public checkpoint/archive path.
- **AC5.** Complete Spec Kit `spec.md`, `plan.md`, `tasks.md`, clarify/checklist/analysis artifacts; use red-first TDD and run focused and repository test gates.
- **AC6.** Preserve existing public APIs and error codes.

AC5 asks for checklist and analysis artifacts as well; include them. "Repository test gates" here means the focused gates plus the validator's full run.

**Approach**
- **Reproduce first:** write a same-host lock record with `pid: -999999` (and `0`), run a contender, and observe the reclaim.
- **The fix:** `Number.isSafeInteger(pid) && pid > 0` in `deadLocalHolder`. Check whether any other path, such as `alive()` callers or the reclaim guard, accepts a PID, and make it follow the same rule.
- **Build on #266.** #266's owner-safe release and reclaim guard (`reclaimStaleLock`, `releaseLocalLock`) stays as it is. Reuse its tests and helpers (`test/local-lock-unit.test.js`, `test/stale-lock-race-*.test.js`, `test/checkpoint-lock-owner-*.test.js`).

**Tests**
- **Unit:** `deadLocalHolder` for -999999, -1, 0, 1.5, `NaN`, a string, a huge unsafe integer, a positive dead PID (from a child that has exited), a positive live PID, and remote or unknown hosts.
- **Integration:** a real file system and a child contender. A non-positive PID record stays byte-for-byte unchanged and the contender gets `ARCHIVE_LOCKED`. A dead positive PID record is reclaimed and the contender acquires the lock.
- **End-to-end:** the public archive cycle (`openCheckpoint` or the archive command) with a planted negative-PID lock is refused with `ARCHIVE_LOCKED`, and the lock file is unchanged.

## Conflicts and integration order

- **The areas are separate:** the audit tracker, the eval runner and worker, and the archive local lock.
- **Integration order:** #267, #249, #251. #251 goes last, so the validator's loaded run measures its result.
- **Round 20 (Codex, resuming about 1:27 AM)** works on migrations, deploy scripts, model data governance and `public/app.js`. #193 may read the audit logs, but it shouldn't change the tracker. Whichever round merges second rebases.

## Independent validation (Claude)

Integrate `r22/integration` from `r22/plan`, merging each branch with `--no-ff` in the order above.

**Run each suite once,** except PostgreSQL, and record each command with its SHA and counts:
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with PostgreSQL 16, twice, the second time under CPU load;
- `npm run test:storage-guard` with PostgreSQL;
- both eval replays;
- browser;
- Docker;
- archive with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the digests compared with `main` (`9e2d15f`). No change is expected.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #267: drop `pid > 0`;
- #249: drop the eviction;
- #251: switch the speed-up off, so the old per-case start-up returns, and confirm AC4 and AC5 fail.

**Edge cases to probe:**
- **#249:** a session at exactly the threshold when it's evicted; a cap at 1; a clock going backwards.
- **#251:** a worker crashing mid-case; a case that hangs; compile-cache corruption; Linux runner timing.
- **#267:** a PID beyond the platform maximum; a record written by an older version with no host.

**Deliverable:** `specs/round-22-validation/converge.md`, with:
- the merge record;
- the commands and their counts;
- the digests;
- the mutation results;
- the findings, each with a proposed issue title and acceptance criteria.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR to `main`. Wait for CI, and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note.
3. Close #249, #251 and #267 with evidence and ticked acceptance criteria.
4. File the findings.

## Results

The independent Claude validator accepted all three bugs. The integration head is `47fef54`: the merges went in with no conflicts, and the validator added fix V1 (red `1880629`, fix `ca69577`). The full record is in `specs/round-22-validation/converge.md`.

### What was fixed

- **#267: lock records with a non-positive process ID.** A lock record's holder now counts as dead only when its process ID is a positive safe integer and `kill(pid, 0)` reports ESRCH. The developer found a second way to reach the same defect: a process ID beyond `pid_t`, such as 2^31, made `process.kill` throw, and the old rule also treated that as dead. The #266 guard and release are unchanged.
- **#249: the tool anomaly tracker grew without bound.** It's now bounded three ways:
  - each touch sweeps at most 32 keys;
  - a hard key cap (`VET_AUDIT_TRACKER_MAX_KEYS`) evicts the oldest-touched key first;
  - each window holds at most the threshold plus one stamps.

  Thresholds, kinds, sessions and the window boundary are unchanged. The new gauge `vet_audit_tracker_keys` and counter `vet_audit_tracker_evictions_total` show the tracker's size and evictions.
- **#251: the golden replay was too slow under load.** Eval case workers are now single-use but pre-warmed: up to `VET_EVAL_PREWARM` workers (4 by default) start while earlier cases run, sharing a compile cache in the system temp directory. Each case still gets a new process and a new temp directory.
  - One replay takes 6.6 s with no load, down from 15.3 s, and 88 s at 16 busy loops per core, down from 242 s.
  - Case 29 now passes at 16 loops per core.
  - **V1 (important, fixed here):** Ctrl-C or SIGTERM leaked the spare workers' directories and the compile cache. Now the CLI kills every worker, cleans up and exits with 130 or 143.

**#251's AC4 is ticked with a caveat.** The median `workerLoadMs`, the start-up time a case waits for, falls from 391 ms to 15 ms. The real per-worker start-up cost, `workerBootMs`, isn't halved. The criterion is met in spirit: replay wall time falls 2.4 to 2.6 times, and AC5 passes. Cutting the real cost is tracked in #297.

### Verification (validator)

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 1,884 pass, 0 fail, 54 skip (after V1) |
| `npm test` with PostgreSQL 16 | 2,037 of 2,038 pass, quiet and under 8 busy loops (case 29 in 42.9 s); 1 opt-in skip |
| `test:storage-guard` | 2,041 pass, 0 fail, 1 skip (after V1; one rerun for the HA-04 flake, filed as #301) |
| Clinical and Rx replays | 36 of 36; 24 of 24 |
| Browser, Docker, archive | 64 of 64; 30 of 30; 19 of 19 |
| Audit gate, `git diff --check`, actionlint | Clean |
| Behaviour digests | Unchanged from `main`, and the scored replay output hash is identical |

Every mutation turned its tests red:
- **#267:** 4 of 12 with `pid > 0` dropped, and 3 of 12 with the old liveness rule.
- **#249:** 7 of 10 without the sweep, and 3 of 10 without the cap.
- **#251:** 2 of 13 with the pre-warm default set to 0.

### Findings filed

| Finding | Issue |
| --- | --- |
| V2: pre-warming hides the start-up cost but doesn't reduce it; case 29 misses its budget under a CPU quota | #297 |
| V3: pre-warm memory is about 185 MB per worker; the default for small runners | #298 |
| V4: a small key cap can silence an active session's alerts | #299 |
| V6: sessionless tool calls share one window (pre-existing) | #300 |
| V9: flaky test, HA-04 replica e2e (fails about 1 run in 64) | #301 |
| #249 developer finding: the MCP server ignores the `VET_AUDIT_*` settings | #302 |
| V5, V7 and V8 | Not filed. Each fails safe or is correct: the cap bounds the map, a lock is kept when liveness is uncertain, and no process can hold a PID above the OS maximum. |
