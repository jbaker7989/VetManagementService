# #37 Newest-first audit history

Status: implemented by Claude with RED-first tests (worker GREEN recorded); Codex independent gates and review pending. Source: GitHub issue and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | API accepts asc/desc, asc default; clinic/filter/order-bound cursor, bounded deterministic snapshot paging | Unit descending cursor/query/scan; real SQLite sparse multi-chunk integration; spawned HTTP paging | RED recorded / worker GREEN; independent gates pending |
| AC2 | History reads and concurrent appends stay outside captured watermark | Real SQLite plus real HTTP self-audit and concurrent append integration/E2E | RED recorded / worker GREEN; independent gates pending |
| AC3 | History defaults newest first; accessible oldest toggle resets paging and ignores stale responses | Browser normal entry default/toggle/reset/race plus request-state unit | RED recorded / worker GREEN; independent gates pending |
| AC4 | Export remains ascending and documented | Real HTTP export integration and API docs | RED recorded / worker GREEN; independent gates pending |
| AC5 | Boundary paging, opposite-order refusal and cross-clinic isolation have new coverage | Unit plus real-boundary integration and browser/HTTP E2E | RED recorded / worker GREEN; independent gates pending |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.

