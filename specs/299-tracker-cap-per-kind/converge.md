# Verification for #299

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Cap 1 retains both kinds with no capacity eviction | Both alerts through `/api/chat` and real tools | Both alerts logged once by `node server.js`; `/api/metrics` reports two retained windows and zero capacity evictions |
| AC2 | Prefer expiry at the exact cutoff, then least recent last alert; verify the bounded sweep across both kinds | Covered by the cap-1 scenario and legacy turnover regression | Legacy running-service expiry, capacity and quiet-period regression |
| AC3 | Four new cases | One new case | One new case |

The #249 unit cap check now expects two retained keys and 18 capacity evictions after ten distinct calls per kind. Its original expectation of one key and 19 evictions described the bug fixed by AC1. The original read-only LRU, exact-cutoff, quiet-period and backward-clock cases pass.

On the plan base, the red run failed five tests on missing alerts, the wrong capacity victim, and shared cap state. Both existing scenarios and the new exact-cutoff test passed on the base. The targeted green run passed 114 of 115, with the existing optional PostgreSQL metrics subtest skipped. A separate 100,000-windows-per-kind probe held 200,000 windows after two capacity evictions. Its peak visit count was three and one explicit sweep visited and reclaimed exactly 32 expired windows.

An existing clock rollback can put an expired window behind a live oldest-touched window. The bounded sweep can defer reclaiming that key until the live head expires. Counting still filters stamps by actual age. This is a low-severity retention delay within the hard cap for callers using a wall clock that moves backward.

See `evidence/reproduction.log`, `evidence/red.log`, `evidence/green.log` and `evidence/gates.log`. The clinical and Rx behaviour input lists exclude every changed path. SQLite and a loopback model stub were sufficient.
