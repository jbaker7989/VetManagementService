# Bug remediation plan: rounds 21–22

Date: 2026-12-31  
Repository: `jbaker7989/VetManagementService`  
Planning base: `main` at `8a38a5cb3c1a2337380720f1bf13e85e6bf874c7`

## Scope and completed prerequisites

Issues #340, #341, and #342 already had implementation, Spec Kit artifacts, unit/integration/end-to-end coverage, and convergence evidence in merged PR #345. The final `main` CI run `53023179606` passed audit, eval, the full storage-guard test suite, and Docker. All three issues are now closed with comments linking PR #345 and the final CI run; do not duplicate their completed implementations in these two rounds.

The six unfinished stories below are the next open bug issues by priority and issue order after those completed items. Round 1 takes #344, #343, and #329. Round 2 takes #328, #327, and #326.

| Round | Issue | Priority / size | Workstream | Dependency and concurrency |
|---|---|---|---|---|
| 1 | [#344](https://github.com/jbaker7989/VetManagementService/issues/344) | P0 / 5 pts | Failure-atomic agent proposal supersession | Start first. Builds on merged #341. Keep separate from #343 until review because both change durable job/proposal publication. |
| 1 | [#343](https://github.com/jbaker7989/VetManagementService/issues/343) | P1 / 3 pts | Mixed-version held-job compatibility | Start after #344 is reviewed and its interfaces/tests are stable. The two stories share worker claim and switch boundaries. |
| 1 | [#329](https://github.com/jbaker7989/VetManagementService/issues/329) | P2 / 1 pt | CPU-independent pre-warm E2E | Independent of the worker work; run in parallel with #344. |
| 2 | [#328](https://github.com/jbaker7989/VetManagementService/issues/328) | P2 / 1 pt | Legacy retention cleanup durability and safe operator output | Independent filesystem/CLI work; run in parallel. |
| 2 | [#327](https://github.com/jbaker7989/VetManagementService/issues/327) | P2 / 1 pt | Deterministic HA-04 lease recovery test | Independent HA test work; run in parallel. |
| 2 | [#326](https://github.com/jbaker7989/VetManagementService/issues/326) | P2 / 1 pt | Eval worker bundle content-based staleness | Independent eval tooling work; run in parallel. |

## Required workflow for every story

Follow `.specify/memory/constitution.md` and GitHub Spec Kit. Each issue gets `spec.md`, `plan.md`, and `tasks.md` under `specs/<issue>-<slug>/`, plus clarify/checklist/analyze/converge artifacts when applicable. Keep acceptance-criterion IDs stable from the live issue through the Spec Kit files, test names, PR, and issue-close comment.

1. Confirm the live issue and `main` SHA. Read relevant code, adjacent specs, and prior regressions. Clarify any contract decision before implementation; do not expand the issue beyond its acceptance criteria.
2. Add at least three distinct automated tests per story, each mapped to an AC: one unit, one integration test across the real project boundary, and one end-to-end test through the normal system entry point. Use synthetic records, scripted model results, and fault injection. Do not use provider-backed evaluations.
3. TDD: add and run a behavior-level failing test before production edits. Record red evidence with exact SHA, command, assertion, and exit status. Implement the smallest change, record green, refactor, and rerun the focused and adjacent regressions. An environment/setup failure is not a valid red result.
4. Use isolated Orca child worktrees for concurrent workers. Do not run workers that edit the same production/test files in parallel. A worker owns its issue-scoped spec, test-first implementation, evidence, commit, and pushed PR. The coordinator owns cross-PR review, integration order, and story status.
5. Coordinator/Codex review checks the diff for race windows, transaction/lease boundaries, retry behavior, privacy-safe logs, cleanup, compatibility, tenant isolation, and test determinism. Execute the focused story suite and relevant existing regressions. Require all CI gates on the latest PR head before merge.
6. After merge, confirm the issue’s acceptance trace and checks, close it with the PR and test evidence, and update this plan with the outcome. For a new confirmed bug/edge case, file a separate `bug` issue with priority/story-point labels, deterministic reproduction, affected behavior, ACs, and unit/integration/E2E coverage; link it from the convergence record and plan.

## Round 1

### #344 — Failure-atomic draft supersession

**Problem and goal.** A pending proposal may be canceled before its replacement and proposal-created event are durable. A crash or insert error can make the prior reviewable draft disappear; recovery can also miss a committed proposal and call the model a second time.

**Acceptance criteria.** Preserve the live issue’s AC1–AC7: replacement is failure-atomic; recovery adopts an already committed proposal for the same job without another model call; a failed replacement keeps the prior pending draft and its audit evidence; both failure boundaries have isolated unit coverage; SQLite and PostgreSQL integrations inject failures and compare proposals/events/job links/model-call counts; authenticated worker and Re-run E2E retains a reviewable draft; preserve #256/#257/#258, clinic switch, and tenant-isolation behavior.

**Test-first map.**

| Level | Required new test before implementation | AC |
|---|---|---|
| Unit | Deterministically fail before replacement insert and between proposal persistence and its event; assert the old draft remains reviewable or the new draft plus event is committed as one recovery unit. Verify order and model-call/adoption counts. | AC1, AC2, AC3, AC4 |
| Integration | On real SQLite and PostgreSQL with separate stores, inject both failure points and inspect proposal rows, event rows, job/proposal links, and recovery calls from independent connections. | AC1–AC5, AC7 |
| E2E | Authenticated visit close and authorized staff Re-run with a scripted worker; inject a replacement failure and verify the staff queue retains the old draft, then verify successful replacement and recovery behavior. | AC1–AC3, AC6, AC7 |

**Implementation boundary and edge cases.** Start from the merged #341 publication fence. Identify the current persistence transaction boundaries before choosing whether to combine insertion/event/supersession or add a recoverable state machine. Keep old-or-new reviewability invariant across failure, retry, worker restart, duplicate triggers, overlapping Re-runs, and event-write crash. Do not cancel the old row before the replacement’s durable success is known. Keep cancellation and replacement audit evidence correlated to the same job/run. Preserve tenant scope and reject stale claims.

**Order.** Develop and test first in Round 1. #343 waits for this story’s publication interfaces to settle. #329 can run concurrently in its own child worktree.

### #343 — Older worker cannot consume a newer held-job representation

**Problem and goal.** During a mixed-version rollout, an old worker can claim a job held by a newer paused/off agent, mark it skipped, and prevent resume from restoring it. The system must preserve held work through a supported version transition or prevent an unsafe transition.

**Acceptance criteria.** Preserve live AC1–AC5: old workers cannot claim new held jobs (or deployment gates prevent the incompatible state); supported resume produces exactly one draft and attempt audit; real PostgreSQL mixed-version pause/off/resume tests; normal admin HTTP and worker-entry E2E proves no queued work is lost; preserve same-version atomicity, clinic isolation, lease expiry recovery, and bounded work.

**Test-first map.**

| Level | Required new test before implementation | AC |
|---|---|---|
| Unit | Invoke the pinned old claim semantics against a held row produced by current code; assert refusal or an explicit rollout-gate decision without changing job state. Include owner/version boundary and expired lease controls. | AC1, AC5 |
| Integration | Run old and current worker/store versions against one disposable PostgreSQL authority. Exercise pause, off, stale lease, and resume; verify one eligible job, one proposal, one attempt audit, and no destructive old-worker transition. | AC1–AC3, AC5 |
| E2E | Authenticated admin toggles pause/off/on through HTTP while the normal worker entry runs; verify the held queue resumes once and the staff-visible result is reviewable. | AC2, AC4, AC5 |

**Implementation boundary and edge cases.** Reuse the #342 supported version gate and #261 switch transaction. Test an old reader/worker with its actual pinned code, not a mock claiming to be old. Keep jobs held across a worker restart, a lease expiration, duplicate switch requests, and mixed clinic identities. Do not expose pause while any incompatible worker can still mutate that clinic’s queue.

**Order.** Start only after #344’s PR has been reviewed and its shared durable publication interface is stable. Integrate/test both stories together before closing either.

### #329 — Pin pre-warm behavior in the two-CPU E2E

**Problem and goal.** Host-dependent pre-warm depth makes #251’s timing assertion unreliable on one- or two-CPU hosts. Make the test independent from production host parallelism or use an invariant that holds at depth one.

**Acceptance criteria.** Preserve live AC1–AC2: pin a deterministic pre-warm depth or assert a depth-one-safe relationship; pass under an emulated two-CPU host.

**Test-first map.**

| Level | Required new test before implementation | AC |
|---|---|---|
| Unit | With injected `availableParallelism` results 1, 2, and >2, verify the test-specific pre-warm policy or the depth-one assertion has deterministic meaning. | AC1, AC2 |
| Integration | Exercise the eval worker startup/configuration boundary with a two-CPU stub and verify the chosen pre-warm depth reaches the actual worker pool. | AC1, AC2 |
| E2E | Run the #251 pre-warm scenario with two CPUs emulated and assert the selected load/boot criterion over repeated worker starts without relying on the host’s real CPU count. | AC1, AC2 |

**Implementation boundary and edge cases.** Prefer pinning the E2E fixture’s own depth when that isolates the intended performance behavior. If the test is changed to a depth-one invariant, justify the threshold from observed measurements and guard the sample size. Keep live-provider mode out of the test; use replay/synthetic mode.

## Round 2

Start the three stories in separate Codex worktrees after Round 1 has passed review and merged. These paths are independent and can be developed in parallel.

### #328 — Sync cleanup and report retention cleanup failure safely

**Problem and goal.** After removing a renamed legacy-import directory, the backup directory is not synced; a host crash can restore the removed directory. The migration CLI also hides `retentionCleanup`, leaving operators unaware of a possibly retained copy.

**Acceptance criteria.** Preserve live AC1–AC3: sync backup directory after post-rename cleanup and record sync failure without a path; print one closed, path-free operator line when cleanup fails; add unit and E2E coverage for both. Add the constitution-required integration level.

**Test-first map.**

| Level | Required new test before implementation | AC |
|---|---|---|
| Unit | Inject sync success/failure and cleanup failure; assert sync ordering, failure metadata, and the exact sanitized message contains no path or sensitive error payload. | AC1–AC3 |
| Integration | Exercise legacy import/rename/cleanup against a real temporary backup directory with a narrow filesystem fault seam; verify successful cleanup is synced and post-rename failure is surfaced without path leakage. | AC1–AC3 |
| E2E | Invoke `migrate:legacy-json` through its normal CLI with cleanup failure injected; assert nonzero result plus one closed safe operator message, no filesystem path, and no false success. | AC2, AC3 |

**Implementation boundary and edge cases.** Keep the durability sync after removal and before reporting success. Cover cleanup succeeding, cleanup failing with the original import error, sync failing after cleanup, retries/replay, and no path in stdout/stderr. Reuse the existing legacy import recovery tests.

### #327 — Remove wall-clock flake from HA-04 PostgreSQL lease recovery

**Problem and goal.** HA-04 PostgreSQL lease recovery returned null once under load and passed on rerun. Replace a fixed timing window with a controlled database clock or bounded observation.

**Acceptance criteria.** Preserve live AC1–AC2: injected clock or bounded wait; 50 runs under eight busy loops with zero failures.

**Test-first map.**

| Level | Required new test before implementation | AC |
|---|---|---|
| Unit | Test the chosen lease-recovery clock/wait helper at just-before, at, and just-after expiry, including cancellation/deadline. No fixed sleep determines correctness. | AC1 |
| Integration | Repeat the PostgreSQL lease claim/recovery with separate connections and the controlled clock/bounded predicate; assert the next holder is visible exactly once. | AC1, AC2 |
| E2E | Run the focused HA-04 recovery scenario 50 times while eight CPU-busy workers run, collecting each test result; require 50/50 pass and no leaked clients, timers, or containers. | AC1, AC2 |

**Implementation boundary and edge cases.** Preserve lease ownership/fencing semantics and existing test cleanup. Keep polling bounded with diagnostics that show last lease/fence state but no connection string. Ensure the stress workers stop in `finally` on success, failure, or timeout.

### #326 — Hash eval bundle inputs and resolved package manifests

**Problem and goal.** Bundle staleness checks only size and mtime, so `package.json` export/main changes and same-size/same-mtime edits can reuse stale output. The CLI default also lacks enough integration coverage.

**Acceptance criteria.** Preserve live AC1–AC3: hash every actual bundle input and relevant resolved package manifest; prove package.json and same-size/mtime-preserving edits rebuild; test bundled CLI defaults (on for replay, off for live and synthetic).

**Test-first map.**

| Level | Required new test before implementation | AC |
|---|---|---|
| Unit | Content digest changes for same-size content with restored mtime and for manifest exports/main changes; unchanged inputs remain fresh. | AC1, AC2 |
| Integration | Build from a temporary fixture package graph with esbuild metafile inputs and resolved manifests, then change only package metadata or same-size bytes and assert the bundle rebuilds. | AC1–AC3 |
| E2E | Invoke the eval CLI through normal replay, live, and synthetic entry flags; verify bundled defaults and a stale bundle rebuild after the fixture package manifest changes. | AC2, AC3 |

**Implementation boundary and edge cases.** Include every metafile input plus package manifests that determine resolution; treat missing/unreadable inputs as stale or a clear safe failure. Handle content change with unchanged size+mtime, mtime change without content change, deletion/addition, package exports/main resolution, and stable manifest order. Do not log private absolute workspace paths into committed test evidence.

## Integration and completion gates

- Round 1 integration order: #344 first; then #343 against the reviewed #344 interface. #329 may merge independently. Run the combined multi-agent focused suite after #344 and #343 land.
- Round 2: review all three PRs independently; after each passes its story gates, merge in dependency-safe order and rerun relevant cross-area tests.
- Per PR: story-specific unit/integration/E2E tests; applicable existing regression files; `git diff --check`; audit; deterministic eval; full test/storage guard; Docker; and any browser/compatibility check named by its plan. Merge only the latest green head.
- After both rounds: verify GitHub issue states, PR list, latest main CI, and working-tree cleanliness. Close only the issue whose code and required evidence are merged. Report every newly filed bug and any unmet edge case instead of marking it complete.

## Progress log

| Round/story | Spec/test-first status | Implementation/PR | Coordinator validation | Issue status |
|---|---|---|---|---|
| Prerequisite #340 | Already complete in merged #345 | Merged | Focused and final main CI passed | Closed with evidence |
| Prerequisite #341 | Already complete in merged #345 | Merged | Focused and final main CI passed | Closed with evidence |
| Prerequisite #342 | Already complete in merged #345 | Merged | Focused and final main CI passed | Closed with evidence |
| Round 1 #344 | Complete; Spec Kit and test-first evidence in PR #352 | `e377529` / PR #352 | Focused local SQLite suite passed (PostgreSQL skipped locally); all GitHub checks passed | Open pending merge |
| Round 1 #343 | Planned; after #344 | Pending | Pending | Open |
| Round 1 #329 | Complete; cleanup-root review correction included | `cf9d2c5` / PR #353 | Focused suite passed 53, one opt-in skip; Linux 1- and 2-CPU runs passed; latest GitHub CI pending | Open |
| Round 2 #328 | Planned; parallel | Pending | Pending | Open |
| Round 2 #327 | Planned; parallel | Pending | Pending | Open |
| Round 2 #326 | Planned; parallel | Pending | Pending | Open |
