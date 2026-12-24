# #37 Newest-first audit history

Status: specified, implementation pending. Source: GitHub issue and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | API accepts asc/desc, asc default; clinic/filter/order-bound cursor, bounded deterministic snapshot paging | Unit descending cursor/query/scan; real SQLite sparse multi-chunk integration; spawned HTTP paging | Pending RED / GREEN |
| AC2 | History reads and concurrent appends stay outside captured watermark | Real SQLite plus real HTTP self-audit and concurrent append integration/E2E | Pending RED / GREEN |
| AC3 | History defaults newest first; accessible oldest toggle resets paging and ignores stale responses | Browser normal entry default/toggle/reset/race plus request-state unit | Pending RED / GREEN |
| AC4 | Export remains ascending and documented | Real HTTP export integration and API docs | Pending RED / GREEN |
| AC5 | Boundary paging, opposite-order refusal and cross-clinic isolation have new coverage | Unit plus real-boundary integration and browser/HTTP E2E | Pending RED / GREEN |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.

