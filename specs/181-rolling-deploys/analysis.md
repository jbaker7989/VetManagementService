# Consistency check

| Criterion | Plan coverage | Verification |
| --- | --- | --- |
| AC1 | PostgreSQL replica services, proxy-only TLS publication, per-replica readiness admission and request failover | Readiness unit tests, real process failover, Compose TLS routing |
| AC2 | Locked, sequential replacement with bounded drain and rollback on operator instruction | Fake-clock shutdown, failed-readiness rollout unit coverage, real signal handling, live smoke through Docker |
| AC3 | Copyable operations and explicit failure and staff-visible behavior | Unit command contract, real failed-readiness isolation, runbook command rehearsal |
