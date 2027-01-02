# #167 integration on #163

- **Branch:** `jbaker7989/next-priority-167-integration` (worktree `/Users/jbaker/orca/workspaces/vet-agent-build/next-priority-167-integration`). It is #163 `6b0a71d` with `jbaker7989/next-priority-167` merged in, plus one commit that changes only shared files:
  - `lib/eval/specialists/index.js`: registers `bill-draft`, `visit-summary` and `owner-reminder` in `SPECIALIST_SUITES`.
  - `test/ma-36-draft-suites-e2e.test.js`: the MA-36 end-to-end test (real CLI replay, synthetic fabricating run, fabricating live report refused by `eval:record` and the gate, per-agent evidence).
- **CI:** `ci-replay-steps.patch` adds the three deterministic replays after #163's "Deterministic triage replay" step. That step is in #163's working tree, not in `6b0a71d`, so the patch is left for the integrator. Apply it with `git apply specs/167-draft-agent-evals/integration/ci-replay-steps.patch` once #163's step is committed.
- **Pending #163 fix:** at `6b0a71d`, `evaluateSpecialist` keeps only `valid` and `metrics`. The e2e assertions that `report.totals.fabricatedFacts > 0` fail until #163 commits its `counts` pass-through (`evidence/integration-e2e-runner-unchanged.log`). With every score field kept, the e2e passes 3/3, as the same log shows. The suites now return `counts: { fabricatedFacts }` and `scorerFiles` (`3d3b472`).
