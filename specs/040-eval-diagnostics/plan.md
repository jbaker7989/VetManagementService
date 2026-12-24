# Implementation plan

Read the full committed batch plan and constitution. Own: scripts/eval.js; lib/eval/runner.js; lib/eval/worker.js; lib/eval/scorer.js; lib/eval/format.js; lib/eval/approver.js; new lib/eval diagnostic and capture modules; test/eval-*.test.js; docs/devops/eval-suite.md.

1. Write at least three distinct NEW tests: unit, integration crossing real project boundary, and E2E through normal entry point. Run against baseline and record expected RED by AC.
2. Implement from tasks with bounded behavior, preserving existing interfaces except additive documented changes. Run focused GREEN and meaningful regressions; capture exact commands, counts, toolchain and SHA.
3. Commit only owned changes with evidence. Codex integrates, independently executes focused/full Node/browser/clinical+Rx replay/Docker/audit suites and reviews surrounding code; Claude fixes review defects RED first.
4. Reconcile every AC, run Spec Kit converge and publish only after gates pass. Remaining blockers must stay open.

Contract decisions: No provider spending authorized by mere credentials. Deterministic synthetic session/provider must exercise real callback path through normal CLI. Separately version additive diagnostic shape. Existing redactPatient is structural; free-text contacts/secrets need conservative policy. Replay source transcript remains executable in memory; persisted captures must be safe and replay-compatible or explicitly document refused capture.

Review risks: Exceptions/abort/incomplete callbacks need safe partial diagnostics. Bounds must apply while accumulating, not just at serialization. Symlink directories and no-clobber atomic publish need real filesystem tests.

