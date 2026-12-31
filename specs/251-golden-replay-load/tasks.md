# #251 tasks

- [x] T1 Reproduce on r22/plan: case 29 at 160 busy loops (`evidence/repro.log`) and per-case timings at 0, 80, 160 loops (`evidence/characterize.log`). (AC1)
- [x] T2 Measure option (b) and record why (a) is ruled out (`clarify.md`). (AC1, AC4)
- [x] T3 Red tests: unit, integration and end-to-end in `test/eval-worker-pool.test.js`, the opt-in load test in `test/eval-replay-load.test.js`; commit `test: red tests for #251` with `evidence/red.log`. (AC3)
- [x] T4 `lib/eval/workerPool.js`, worker ready message, `runCase` on slots, launcher in `scripts/eval.js`, `workerBootMs` timing. (AC1, AC2, AC4)
- [x] T5 Green: `evidence/green.log`. (AC3)
- [x] T6 Load runs: case 29 at 0 and 160 loops, characterization after the change (`evidence/load.log`, `evidence/characterize.log`). (AC4, AC5)
- [x] T7 Digest before and after (`evidence/digest.log`), targeted gates (`evidence/gates.log`), `converge.md`. (AC4)
- [x] T8 Docs: `docs/devops/eval-suite.md` (pre-warmed single-use workers, `VET_EVAL_PREWARM`). (AC2)

## #329 tasks

- [x] T329-1 Reconcile #329 with the #251 spec, #298 and the already merged PR #345. Complete clarify, checklist and analysis before changing the harness.
- [x] T329-2 Add and run a failing small-host CLI regression first. Add an isolated IPC gate unit test (329-AC1), a stalled real worker integration test (329-AC1, #251 AC2), and a one-CPU CLI replay (329-AC1, 329-AC2). Keep full two-CPU coverage (329-AC2, #251 AC2 and AC4). Red evidence is in `evidence/329-red.log`.
- [x] T329-3 Implement the bounded test-only gate and low-CPU preload. Verify explicit depths, early fork assignment, controlled readiness, zero start-up wait, complete reports and cleanup.
- [x] T329-4 Run the focused eval tests and full test suite. Exercise the gate with pre-warming disabled as a negative control and record the results in convergence.
