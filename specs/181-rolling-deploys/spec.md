# HA-05 Multi-replica deployment with zero-downtime rolling deploys

Issue [#181](https://github.com/jbaker7989/VetManagementService/issues/181).

- **AC1.** A deployment definition (Compose or Kubernetes) runs at least two app replicas behind a TLS-terminating load balancer that routes on `/readyz`.
- **AC2.** A rolling deploy drains one replica at a time; a smoke test running throughout sees no failed request.
- **AC3.** The runbook documents scaling, draining and rollback.

The test stack uses synthetic data, PostgreSQL 16, an isolated Compose project, and a certificate generated during the test. Existing PostgreSQL session, turn lease and migration behavior remains authoritative.
