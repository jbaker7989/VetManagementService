# Convergence

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Step order and failure | PostgreSQL snapshot precedes migration | TLS maintenance, measured outage and readiness |
| AC2 | Recovery decision and restore order | Transactional PostgreSQL dump and restore | Restore and start the previous release |
| AC3 | Routing opens only after readiness | Restored schema and data | Incompatible roll refused and replacements ready |

The [red run](evidence/red.log) failed all five new tests. The [green run](evidence/green.log) passed all five. The 2026-12-28 Docker rehearsal measured a 3.915-second maintenance interval, observed HTTP 503 with `Retry-After: 30`, validated both new replicas, and restored the previous release and its existing record. [Targeted gate counts](evidence/gates.log) cover the touched proxy and deployment modules.
