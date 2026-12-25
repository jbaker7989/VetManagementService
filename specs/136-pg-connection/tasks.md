# Tasks and acceptance mapping (#136)

- [x] Read the constitution, the round 8 plan (#136, K2, K4) and issue #136.
- [x] Copy the K2 signatures from `r7-135/lib/storage/postgresAuthority.js` (read-only); build against a stub.
- [x] Clarify scope with the coordinator: the process store is built in `lib/agentSession.js` (and `agent-home/mcp/server.js`); one `authority: configuredAuthority()` line each was approved, as was `deploy/postgres-init.sh`.
- [x] Write spec and plan, then the failing tests (unit, integration, e2e, Docker) before any implementation.
- [x] Record the failing-first run (below).
- [x] Implement `lib/storage/config.js`, `lib/storage/select.js`, `scripts/db-migrate.js`, the `server.js` readiness and shutdown changes, Compose services and the init script (AC1–AC7).
- [x] Docs: `.env.example`, README env table and Docker section, the runbook and storage-authority PostgreSQL sections.
- [x] Run every required suite; converge; one local commit.

| Level | Test | Acceptance |
|---|---|---|
| Unit | `test/storage-config-unit.test.js` (10): defaults, VET_STORAGE values, DATABASE_URL required/validated/never shown, K1-style integer rules for the three pool settings (-1, 0, abc, 1e999, bounds, blank), VET_PG_SSL modes, TLS with VET_CLINIC_ID, URL ssl options refused, pool options, SQLite selects nothing, lazy single pool and full delegation, close order and idempotence, sanitised health | AC1, AC2, AC3, AC4, AC7 |
| Integration | `test/storage-selection-integration.test.js` (4): real store and real HTTP app on the selected authority (stub K2 adapter over a real SQLite authority); SQLite unchanged (authority file location, readiness body keys); readiness `database` field, 503 without details; `/livez` never touches storage; `runMigrate` with the configured pool, always drained, refuses SQLite and invalid settings | AC3, AC4, AC5 |
| End-to-end | `test/storage-postgres-e2e.test.js` (4): real `server.js` and `scripts/db-migrate.js` processes with `VET_STORAGE=postgres` (`pg` and the adapter swapped by `test/helpers/fake-pg-hooks.js`): readiness with migration version, one pool, pool drained after the listener closes and before `shutdown: complete`; unavailable database gives 503 while `/livez` is 200; invalid settings stop startup with no URL in the output; migrate job success, SQLite refusal, redacted failure | AC1, AC2, AC4, AC5, AC7 |
| Docker | `test/docker/postgres.docker.test.js` (5): both Compose files stay on SQLite without the profile; with `postgres` profile: `postgres:16`, named volume, `pg_isready` healthcheck, init script, no host port, no committed password, migrate before app; full rehearsal (postgres healthy, migrate exit 0, app ready on PostgreSQL with TLS `require` as `vetscribe_app`, graceful stop exit 0, restart with idempotent re-migrate). The rehearsal skips until the #135 adapter and `pg` are on the branch. | AC6, AC4, AC7 |

## Failing-first evidence

Run before any implementation (Node 24, `evidence/red.log`, `evidence/red-docker.log`):

```
node --test test/storage-config-unit.test.js test/storage-selection-integration.test.js test/storage-postgres-e2e.test.js
tests 6, pass 0, fail 6
  unit, integration: ERR_MODULE_NOT_FOUND lib/storage/config.js
  e2e readiness: body.database actual undefined, expected { status: 'ok', migrationVersion: '001-authority.sql' }
  e2e unavailable database: /readyz actual 200, expected 503
  e2e invalid settings: "startup was not stopped for ["VET_STORAGE"]" (server kept running on SQLite)
  e2e migrate: ERR_MODULE_NOT_FOUND scripts/db-migrate.js

node --test test/docker/postgres.docker.test.js
tests 5, pass 0, fail 4, skipped 1 (rehearsal: no #135 adapter on this branch)
  compose config: no migrate dependency, no postgres/migrate services under the profile
```

## Real PostgreSQL rehearsal (evidence/docker-rehearsal-with-135.log)

The Docker rehearsal was run in a scratch copy of this branch with the current #135 work in progress
(`r7-135/lib/storage/postgresAuthority.js`, its migrations and the `pg` 8.23.1 lockfile) copied in. None of it was committed.
Result: 5/5 pass, including postgres:16 with TLS, migrate exit 0, app ready on PostgreSQL, graceful stop exit 0,
restart and idempotent re-migrate. Two test fixes came from it: #135 reports `migrationVersion` as a number, and a
port-0 publish changes on restart. The rehearsal also confirmed that the init script prints no password.

## Final results

See converge.md.
