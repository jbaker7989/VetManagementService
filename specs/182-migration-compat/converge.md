# Convergence

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | SQL policy | Migration ledger under PostgreSQL | Previous-ref CI policy and Docker rolling |
| AC2 | SQL policy and SemVer | PostgreSQL schema and previous runtime | Previous-ref CI, legacy and bridge paths |
| AC3 | SemVer | N/N+1 live ledger and writes | Docker rolling |

The [red run](evidence/red.log) failed all six new tests. The [green run](evidence/green.log) passed all six. [Targeted gates](evidence/gates.log) include 89 existing regression checks and 77 tests from the actual `r20/plan` previous ref. The Compose rehearsal served 105 verified TLS requests without failure.

Migration 009 leaves 008 available for #56. If the other round ships 008 before this release, verify its declaration and re-run both compatibility gate modes at integration. The first deployment uses #275 cutover because existing images reject any additional ledger row.
