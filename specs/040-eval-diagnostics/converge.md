# Codex converge

Local requirements, plan, tasks, implementation and independent validation converge. All AC mappings and RED/GREEN names are in tasks.md and evidence/README.md; the authoritative integration commands/counts/logs and reviewed limitations are in [batch converge](../batch-37-40-67/converge.md).

- [x] At least three distinct new automated levels, with expected RED before production implementation.
- [x] Unit, real-boundary integration and normal-entry E2E GREEN independently executed.
- [x] Full relevant Node/browser/clinical-and-Rx replay/Docker/current-audit gates pass without skipped checks or weakened thresholds.
- [x] Codex surrounding-code review, Claude RED-first fixes and documented residuals reconciled.
- [x] Reviewable PR, verified upstream push and exact-head CI; issue Complete only after these gates.

Publication evidence: [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124), pushed head e1e58b4045c60bafe00223b07aeb22f3c5641c56 independently matched by ls-remote and [CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) success (audit/eval/test/docker). Final documentation head must also pass its exact-head checks before the issue is closed; final result is recorded in PR checks and issue completion evidence.
