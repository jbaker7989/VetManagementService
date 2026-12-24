# #40 Bounded safe eval diagnostics

Status: specified, implementation pending. Source: GitHub issue and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | Versioned bounded final reply and tool traces with actual outcome, code and monotonic duration | Unit collector/bounds/outcomes; actual callback worker integration; synthetic CLI E2E | Pending RED / GREEN |
| AC2 | Redact contacts/secrets/nested values before persistence and console; retain only documented expected fields | Unit safe serializer/cycles; real serializer+filesystem integration; CLI inspect artifacts | Pending RED / GREEN |
| AC3 | Failed fields retain safe expected/actual and distinguish absent/null/false/zero/empty | Unit scorer; real evaluation and CLI failure report | Pending RED / GREEN |
| AC4 | Separate capture directory; overwrite reference requires explicit flag; atomic canonical path and collision safety | Unit identifier/path; real temp filesystem integration; CLI traversal/symlink/collision/overwrite E2E | Pending RED / GREEN |
| AC5 | New tests at unit/integration/E2E; clinical and Rx replay remain compatible | Focused tests and independent full replay gates | Pending RED / GREEN |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.

