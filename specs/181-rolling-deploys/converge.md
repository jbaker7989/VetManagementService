# Convergence

| Acceptance criterion | Unit | Integration | End to end |
| --- | --- | --- | --- |
| AC1 | The shutdown controller marks the replica unready before waiting on active responses. | Two real app processes on PostgreSQL. The health probe fails during SIGTERM and the proxy continues to serve readiness and patient reads from the surviving process. | Compose renders the shared PostgreSQL 16 stack. Requests verify the TLS CA and use the nginx pool. The test observes both replicas serving before and after replacement. |
| AC2 | A fake clock covers graceful completion, deadline expiry and cleanup. A failed admission stops the rollout. | A POST accepted by the first process finishes during its drain. A new POST gets 503 and the sibling resumes the session from shared state. | The CLI replaces two distinct containers in sequence. Docker events establish the order of clean stops and starts. Signed-in reads and keyed synthetic writes run throughout. |
| AC3 | The runbook contains the rollout, scale, drain and rollback commands and explains affinity and 503 handling. | The manual SIGTERM drain is exercised against PostgreSQL with a ready peer and the shared session remains available after exit. | The runbook commands add and drain the third replica, refuse an unready image while leaving the second replica in place, reject a changed migration history before either replica stops, and restore the prior tag. |

The unit and integration tests are `test/ha05-rolling-deploy-unit.test.js` and `test/ha05-rolling-deploy-integration.test.js`. The end-to-end test is `test/docker/ha05-rolling-deploy.docker.test.js`. The Docker fixture seeds a synthetic durable staff session and exercises normal staff authorization on `GET /api/patients` and the keyed correction route.

The red tests were committed as `a840883` and failed all six cases. The final targeted suite passed 43 tests, including all six HA-05 cases, and the legacy Compose settings check passed separately. The Docker rehearsal verified 306 TLS requests with zero failures and recorded both original containers exiting cleanly. See [red evidence](evidence/red.log), [green evidence](evidence/green.log), and [gate counts](evidence/gates.log).

Shared edits extend timing validation and shutdown wiring in `lib/envConfig.js`, `lib/shutdown.js` and `server.js`. `.env.example`, `README.md`, and `test/strict-env.test.js` document and verify the new setting. The existing Compose files and Docker pipeline test account for both drain and cleanup in the stop grace.

| Severity | Finding |
| --- | --- |
| Important | The full Node gates reported startup and timing failures under shared-host load. Two documentation regressions seen in the SQLite retry were fixed. The PostgreSQL retry was stopped at the coordinator's direction. The merged-branch validator owns the next full runs. |
| Important | PostgreSQL readiness requires an exact migration manifest. Images with a changed migration history need a separate database cutover. The rollout rejects them during preflight and leaves the serving pool intact. |
