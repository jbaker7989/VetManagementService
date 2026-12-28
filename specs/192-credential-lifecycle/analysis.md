# Consistency and checklist for #192

| Criterion | Design | Verification |
| --- | --- | --- |
| AC1 | Stable machine identity over overlap, restart-based OIDC and model updates, one database role at a time, historical archive trust | U1–U2, I1–I2, E1–E3 and A1–A2 exercise synthetic credentials at all levels. Runbook covers preparation, cutover, verification and rollback. |
| AC2 | All manifest readers select a public key by ID. Writers check the active pair. Historical manifests keep their bytes and hashes. | U2 covers legacy and malformed signatures. A1 archives across a rotation using real PostgreSQL and versioned Object Lock, exercises restore and rejects a removed historical key. A2 inspects the original objects through the verifier and checks the two actual signing IDs. |
| AC3 | Production requires expiry. The HTTP guard denies at the boundary and records a closed audit reason. The authenticated scrape publishes bounded machine and certificate gauges and OBS-03 alerts. | U1, U3–U4, I1 and E1 cover expiry boundary, metrics and alerts through normal routes. |

- [x] Criteria are verbatim and traceable to tasks and tests.
- [x] Legacy deployments have an explicit migration path.
- [x] Tests use isolated storage, certificates, providers and credentials.
- [x] Failures use fixed diagnostics and closed metric labels.
