# #251 clarify

1. **Is per-case process isolation a documented safety property?** Yes. `docs/devops/eval-suite.md` (Failure diagnostics):
   "Each case runs in its own worker process with its own collector, so traces cannot leak between cases", and
   `lib/eval/worker.js`: "One child per case: agentSession's singleton store and sessions cannot cross cases". So option (a),
   reusing a worker for several cases, is ruled out, as the plan says.
2. **Which option, then?** Measured on r22/plan (10 cores, Node 24.20.0):
   - (b) compile cache alone: worker imports 2,339 ES modules (951 from `@earendil-works/pi-coding-agent`). The time is
     module resolution and linking, not compilation: `NODE_COMPILE_CACHE` cut the import from ~320 ms to ~265 ms (about 18%).
     Case 29 already sets it (#265). Not enough on its own for AC4.
   - (c) pre-warm: chosen. Each case still gets a brand-new, single-use worker process and a brand-new temp directory, but
     the process is forked (and loads its modules) while earlier cases run. Up to `VET_EVAL_PREWARM` (default 4, 0 to 8;
     0 turns pre-warming off and restores the old on-demand fork) spare workers wait, never more than the cases left.
   - Bundling the worker graph (esbuild is only a transitive dependency of tsx) was rejected: it would test a bundle, not
     the source modules, and `import.meta.url`-relative reads in the SDK would change.
3. **What does `workerLoadMs` mean now?** The start-up the case waits for: from the moment the case is ready to run on its
   worker (after its seed) until that worker has loaded its modules, 0 when it was already loaded. That is the same quantity
   as before for an on-demand fork (fork, then load). The worker's own process start and load time is reported separately
   as `workerBootMs`, so the CPU cost of start-up stays visible; pre-warming hides it from the critical path, it does not
   remove it (the compile cache removes about 18%). Reviewers should read AC4 with this in mind.
4. **Deadlines.** Unchanged: 180 s test, 10 s margin, 170 s child deadline; a case's own 30 s (replay) / 180 s (live) timer
   still starts when its case message is sent.
5. **Load profile.** #265's `specs/265-eval-replay-load/evidence/load-profile.mjs` with 16 x cores busy loops (160 here).
   The automated load test is opt-in (`VET_EVAL_LOAD_LOOPS`), because 160 busy loops must not run inside `npm test`.
6. **Digest.** No digest input is touched: `lib/eval/*`, `scripts/eval.js` and tests are not in `clinicalBehaviorFiles()`.

## #329 clarification

- The maintained branch already pins depth 1 and verifies that each spare fork precedes its assigned case. Extend that check to observe readiness under controlled slow start-up. Retain both the all-case fork-order check and scored-report comparison.
- Stub CPU discovery only inside the replay CLI. The test controls the two compared depths, and #298 owns automatic depth selection. The one-CPU check provides an additional control for the same depth-1 schedule.
- The requested `docs/plans/bug-remediation-rounds-21-22.md` is absent from the checkout and local Git refs. The tracked round 21 and 22 plans are `docs/product/02-planning-and-alignment/plan-dev-round-21.md` and `plan-dev-round-22.md`. Their #265 and #251 sections supply the original deadlines, cleanup, full fixture comparison and no paid eval requirements. Use the current dispatch's validation and GitHub handoff instructions.
