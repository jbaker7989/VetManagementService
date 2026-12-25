# Implementation plan: #135

## Review of the round 7 partial work
Kept: the `pg` pin, the CI service, the migration runner shape (advisory lock, checksums, grants), the append-only and clinic triggers, the bounded retry helper, the in-process queue and expiring handles, and the throwaway-schema test factory with NOLOGIN roles.

Replaced, with the failing test that proved each problem:
1. **Stale writer snapshots.** Writers locked with `SELECT … FOR UPDATE`. At SERIALIZABLE the snapshot is taken by that statement, *before* its lock wait, so a second process kept reading pre-commit state. It missed the first process's idempotent request and inserted a duplicate event (`23505`). Fix: `LOCK TABLE chain_heads IN EXCLUSIVE MODE` is the first statement. It takes no snapshot, so the snapshot starts after every earlier writer has committed.
2. **Sequence gaps.** `GENERATED ALWAYS AS IDENTITY` loses values on rollback and on every retry, and `lib/archive/batch.js` halts on any audit gap (`ARCHIVE_SOURCE_GAP`). Fix: plain `bigint` keys allocated `max + 1` under the writer lock, for audit events, revisions, agent messages, the controlled-substance log and catalog flags. A new shared contract test covers this on both adapters.
3. **Missing K2 parts.** Added `postgresHealth` (out of the queue, time-bounded, generic output) and `close()` draining the pool once, supplied or owned.
4. **Error mapping.** Connection errors such as `ECONNREFUSED` escaped as raw driver errors. Fix: driver errors are tagged where they are raised and become generic `StorageError`s; errors from callbacks and hooks pass through unchanged.
5. **Round-trip parity.** Several reads returned stored JSON instead of typed columns, so undefined fields were dropped and upserts merged JSON. Fix: fully typed tables (leases, ledger, agent messages and conversations, controlled log, flags, acks) map from columns exactly as SQLite does. JSONB holds only document payloads: records, audit events, revision entries and request results.

## Design
- **Roles.** A migrator owns the schema and runs `migratePostgres`. The app pool gets USAGE plus DML, minus UPDATE/DELETE/TRUNCATE on append-only tables, minus writes to `schema_migrations`. `ready()` only verifies checksums.
- **Writes.** `BEGIN ISOLATION LEVEL SERIALIZABLE`, then `LOCK TABLE chain_heads IN EXCLUSIVE MODE`, then the callback, `beforeCommit`, `COMMIT` and `afterCommit`. Only `40001`/`40P01` retry, up to `maxAttempts` (1–10, default 4). An `afterCommit` failure surfaces once and never replays.
- **Reads.** `REPEATABLE READ READ ONLY`, so a read sees one committed snapshot and cannot write.
- **Health.** `postgresHealth` checks connectivity and migration checksums directly on the pool, bounded by `timeoutMs` (default 2000). It returns `{ ok: true, migrationVersion: 1 }` or `{ ok: false, migrationVersion: null }`.

## Analyze / checklist
- All `AUTHORITY_TX_METHODS` are covered by the unchanged shared contract plus one additive contract test.
- All values are bound parameters. Only validated identifiers (schema, role, fixed table names) are interpolated.
- Tests use only synthetic data and a throwaway local container. No password is committed: CI's value is documented as test-only.
- Files stay within the plan list: the adapter, migrations, port docs, `test/storage-contract/`, `test/postgres-authority.test.js`, `package*.json`, the CI test-job service, `.env.example`, and specs.
