# #40 Bounded safe eval diagnostics

Status: implemented by Claude worker with RED/GREEN evidence (`evidence/README.md`); Codex independent gates and converge pending. Source: GitHub issue and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | Versioned bounded final reply and tool traces with actual outcome, code and monotonic duration | Unit collector/bounds/outcomes; actual callback worker integration; synthetic CLI E2E | RED recorded / focused GREEN; independent gates pending |
| AC2 | Redact contacts/secrets/nested values before persistence and console; retain only documented expected fields | Unit safe serializer/cycles; real serializer+filesystem integration; CLI inspect artifacts | RED recorded / focused GREEN; independent gates pending |
| AC3 | Failed fields retain safe expected/actual and distinguish absent/null/false/zero/empty | Unit scorer; real evaluation and CLI failure report | RED recorded / focused GREEN; independent gates pending |
| AC4 | Separate capture directory; overwrite reference requires explicit flag; atomic canonical path and collision safety | Unit identifier/path; real temp filesystem integration; CLI traversal/symlink/collision/overwrite E2E | RED recorded / focused GREEN; independent gates pending |
| AC5 | New tests at unit/integration/E2E; clinical and Rx replay remain compatible | Focused tests and independent full replay gates | RED recorded / focused GREEN; independent gates pending |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.


## Codex local acceptance reconciliation

Local implementation, independent review and test gates passed on integrated code aac4cc9 including main 87c31e0. See [batch converge](../batch-37-40-67/converge.md) for exact commands, counts, logs, upstream reconciliation and residuals. Publication and exact-head CI remain a separate gate before issue completion.

## Publication

Development and independent acceptance gates complete. [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124) is reviewable and unmerged. [Initial publication CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) passed on exact head e1e58b4; final documentation-head verification and issue lifecycle evidence live in the PR checks and issue comments.
