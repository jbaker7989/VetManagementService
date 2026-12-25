# #135 DB-02: PostgreSQL adapter

**Feature:** #133 DB-001 PostgreSQL storage · **Depends on:** #134 (async port) · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-8.md` (K2 owned, K3 mirrored)
**History:** started by Codex in round 7 (uncommitted, stopped at its usage limit); reviewed and finished by Claude in round 8.

## Story
As an operator, I want a PostgreSQL adapter that passes the same contract suite as SQLite.

## Acceptance criteria
- **AC1 Schema and port.** `lib/storage/postgresAuthority.js` uses `pg` (pinned 8.23.1) and implements every `AUTHORITY_TX_METHODS` operation. Versioned, checksummed SQL migrations under `lib/storage/migrations/pg/` create every table on the base branch, including `agent_conversations` and `controlled_substance_log`, with typed key columns and `data JSONB` for document payloads.
- **AC2 Transactions.** Writes run at `SERIALIZABLE` with bounded retry on `40001` and `40P01`. Hash-chained logs serialise through locked chain-head rows. Committed sequences keep strict, gap-free ordering, including across processes and after rollbacks or retries.
- **AC3 Append-only, twice.** plpgsql triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on every append-only table. The app role also lacks those grants and has no DDL. Tests run as the app role and prove both layers. The K3 trigger makes meta `clinic_id` write-once; rewriting the same value is a no-op.
- **AC4 Contract suite.** The shared suite runs against PostgreSQL 16 when `VET_PG_TEST_URL` is set, and skips explicitly otherwise. CI's `test` job runs it on a `postgres:16` service.
- **AC5 K2 interface.** `createPostgresAuthority({ pool | connectionString, schema = "vetscribe", maxAttempts })`; `migratePostgres({ pool, schema, appRole })` is idempotent under an advisory lock and records versions in `schema_migrations`; `postgresHealth(authority)` returns `{ ok, migrationVersion }` and never includes connection details or error text; `close()` drains the pool.

## Clarify
- **Not in scope (#136):** server wiring, `VET_STORAGE`, pool settings, Compose, readiness routes and the migration CLI. No HTTP routes or UI change.
- **Not in scope (#141):** legacy JSON import into PostgreSQL. `ready()` verifies the schema; it never imports and never runs DDL.
- **Matrix wording.** The issue asks for "a Postgres matrix leg". The round 8 plan narrows this to a service on the existing `test` job, so `npm test` runs the contract on both adapters in one leg.
- **Retry semantics.** A retry re-runs the whole write callback, so callbacks keep external side effects outside the transaction. This is documented on the port.
