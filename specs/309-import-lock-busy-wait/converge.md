# #309 Convergence

| AC | Unit | Integration | End to end |
| --- | --- | --- | --- |
| AC1 | Two busy responses then success, persistent busy until the deadline, and propagation of a different error | The same-destination contender waits while SQLite readiness is busy | A second npm process exits 2 with exactly the closed `IMPORT_IN_PROGRESS` diagnostic |
| AC2 | The contention cases above | Two real SQLite imports, with the first in `beforeCommit` for 8 s. The first imports, the second is refused or sees the completed import, a rerun is `already_imported`, and exactly one copy is retained | Two npm processes overlap a write held longer than SQLite's busy timeout. The holder exits 0 with the import counts |
| AC3 | An 8 s simulated clock jump preserves the fence, owner and five-second renewal window on commit and rollback, with the data committed or rolled back accordingly | A second connection observes a live lease with the original fence immediately after the held import's commit | The first command's prolonged SQLite writer excludes the second command through its wait deadline |

[Base reproduction](evidence/repro.log) records the observed readiness failure. [Red](evidence/red.log) records 7 failures on the base implementation. [Green](evidence/green.log) records 7 passes. [Targeted gates](evidence/gates.log) record 206 passes, 3 PostgreSQL skips, a passing audit gate and the diff check.

The change outside the plan's listed production files is the `lib/store.js` constructor pass-through for SQLite setup retries. The operator documentation is updated as requested. Neither the clinical nor the Rx behaviour file list overlaps the change.

**Open finding, low severity.** A held SQLite lease can still expire during a sufficiently long read on its own authority. An independent probe held a read for 1.15 s with a 1 s TTL; a waiting connection claimed fence 2 while the first connection's read still held fence 1. The WAL read does not exclude another writer and the heartbeat still shares the reader's queue. AC3 covers the holder's own write transaction.
