# Round 13 independent validation

## Scope

Claude worked in five isolated worktrees based on `04b5977`. Codex integrated them in plan order and took the latest `main` at `93bbed9` into the candidate. That base includes the already-merged Round 14 and Round 15 work. The candidate and exact test runs are listed below.

| Issue | Acceptance evidence |
| --- | --- |
| #188 | [Alerting convergence](../188-obs03-slo-alerts/converge.md) |
| #191 | [Browser-header convergence](../191-sec03b-security-headers/converge.md) |
| #211 | [Production storage convergence](../211-dep06-postgres-production/converge.md) |
| #232 | [Expiry audit recovery convergence](../232-expiry-audit-recovery/converge.md) |
| #234 | [PostgreSQL connection-loss convergence](../234-pg-connection-loss/converge.md) |

## Independent checks

| Check | Revision | Result |
| --- | --- | --- |
| Focused story suites | `3f3d39b` | 77 passed with PostgreSQL and real Prometheus |
| Corrected PostgreSQL fault fixtures | `777ad7d` | 19 passed |
| Full suite with PostgreSQL 16 | `f068030` | 1,788 passed, zero failures, cancellations or skips |
| Full suite without PostgreSQL | `3f3d39b` | 1,653 passed, 43 skipped, zero failures |
| Headless Chrome | `777ad7d` | 63 passed |
| Docker | `777ad7d` | 29 passed |
| Archive with PostgreSQL | `f068030` | 17 passed |
| Clinical and Rx replays | `f068030` | 36 clinical cases at 100% capture and safety, and 24 Rx cases passed |
| Dependency audit, Actionlint and diff check | `f068030` | Passed |

Full application suites used Node 24.20.0 and test concurrency two. The change from `3f3d39b` to `f068030` touches tests, test evidence and alerting documentation. The first PostgreSQL run caught a race between the fixture's termination response and the expected prompt rejection. The revised fixture uses explicit readiness and release barriers and passed the full rerun. The Prometheus fixture uses Docker Desktop networking locally and a loopback-only host-network path on Linux. The Linux branch has a unit check, with native Linux end-to-end validation in GitHub CI.

The Linux fixture follow-up coexists with the application candidate above. A native filesystem probe confirmed that the Prometheus image runs as a non-root user and cannot read a private host-owned temporary directory. The updated synthetic fixture passed 12 independent unit and rule checks, and Claude passed all 14 alerting tests.

## Review and follow-up

- The combined defect probe used real PostgreSQL 16 and ended the checked-out session during expiry auditing. The first sweep reported a durable retry, approval stayed ineligible, and a second sweep produced exactly one expired terminal without writing a record.
- Clinic binding and aggregate samples were checked with PostgreSQL and overlapping authorized scrapes. [#236](https://github.com/jbaker7989/VetManagementService/issues/236) tracks missing pool and retry measurements on the configured PostgreSQL adapter. [#237](https://github.com/jbaker7989/VetManagementService/issues/237) tracks false source-down signals on overlapping healthy scrapes.
- Codex reproduced stale SQLite output from the production-configured export and filed [#238](https://github.com/jbaker7989/VetManagementService/issues/238). Round 14 fixed it and closed the issue.
- Codex reproduced patient and owner names in tool-call diagnostics using a synthetic event and filed [#245](https://github.com/jbaker7989/VetManagementService/issues/245).
