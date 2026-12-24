# #67 Compatible dependency security patches

Status: specified, implementation pending. Source: GitHub issue and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | npm audit fix without force preserves package.json ranges unless demonstrated constraint | Unit current resolved graph RED; lock diff/range check; npm ci reproducibility | Pending RED / GREEN |
| AC2 | Fresh production audit documents exact resolved and residual advisory identities on current main | Unit security constraints; installed dependency integration; fresh audit JSON and gate | Pending RED / GREEN |
| AC3 | Full Node/browser/clinical/Rx/Docker regression suites pass | Independent complete suite evidence and packaging regression if reproduced | Pending RED / GREEN |
| AC4 | Normal MCP stdio starts, lists tools, answers synthetic list_patients; HTTP readiness/read works | New spawned MCP/HTTP E2E; installed MCP integration; bounded child cleanup/clean stdout/redaction | Pending RED / GREEN |
| AC5 | Reviewable PR lists every fixed advisory and residual scope | Resolved/residual advisory evidence, PR and final converge | Pending RED / GREEN |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.

