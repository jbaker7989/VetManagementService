# #37 Newest-first audit history

Status: implemented by Claude with RED-first tests (worker GREEN recorded); Codex independent gates and review passed. Source: GitHub issue and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | API accepts asc/desc, asc default; clinic/filter/order-bound cursor, bounded deterministic snapshot paging | Unit descending cursor/query/scan; real SQLite sparse multi-chunk integration; spawned HTTP paging | RED retained / Codex independent GREEN |
| AC2 | History reads and concurrent appends stay outside captured watermark | Real SQLite plus real HTTP self-audit and concurrent append integration/E2E | RED retained / Codex independent GREEN |
| AC3 | History defaults newest first; accessible oldest toggle resets paging and ignores stale responses | Browser normal entry default/toggle/reset/race plus request-state unit | RED retained / Codex independent GREEN |
| AC4 | Export remains ascending and documented | Real HTTP export integration and API docs | RED retained / Codex independent GREEN |
| AC5 | Boundary paging, opposite-order refusal and cross-clinic isolation have new coverage | Unit plus real-boundary integration and browser/HTTP E2E | RED retained / Codex independent GREEN |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.


## Codex local acceptance reconciliation

Local implementation, independent review and test gates passed on integrated code aac4cc9 including main 87c31e0. See [batch converge](../batch-37-40-67/converge.md) for exact commands, counts, logs, upstream reconciliation and residuals. Publication and exact-head CI remain a separate gate before issue completion.

## Publication

Development and independent acceptance gates complete. [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124) is reviewable and unmerged. [Initial publication CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) passed on exact head e1e58b4; final documentation-head verification and issue lifecycle evidence live in the PR checks and issue comments.
