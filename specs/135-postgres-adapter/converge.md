# Converge: #135 DB-02

## Acceptance review
- **AC1:** `pg` 8.23.1 (exact pin). `001-authority.sql` creates every base-branch table: meta, records, revisions, audit_events, requests, leases, legacy_import_rows, agent_messages, agent_conversations, controlled_substance_log, catalog_flags and catalog_flag_acks, plus `chain_heads`. Tables have typed keys and JSONB document payloads. All 40 port operations pass the unchanged shared contract on PostgreSQL 16.
- **AC2:** writes run at SERIALIZABLE and take `LOCK TABLE chain_heads IN EXCLUSIVE MODE` before any snapshot. `40001`/`40P01` retry the whole callback, at most `maxAttempts` times. Sequences are allocated max+1 under the lock, so they stay gap-free after a rollback or retry. Proven across four independent authorities: contiguous sequences, hash chains in commit order, and one idempotent result under contention.
- **AC3:** triggers reject UPDATE, DELETE and TRUNCATE on all six append-only tables, as the owner. The app role has no such grants and no DDL, and gets `42501`. Both layers are tested as the app role on separate connections. The K3 `clinic_id_write_once` trigger rejects a changed or deleted clinic_id and allows rewriting the same value.
- **AC4:** the contract runs inside `npm test` when `VET_PG_TEST_URL` is set, and skips explicitly otherwise. CI's `test` job has a `postgres:16` service with a documented test-only password.
- **AC5 (K2):** `createPostgresAuthority`, `migratePostgres` (advisory lock, idempotent, checksummed `schema_migrations`), `postgresHealth` → `{ ok, migrationVersion }` with no details, and `close()` draining the pool once.

## Deviations and decisions
- **`test/dependency-security.test.js`** (outside the plan's file list). The coordinator approved adding the exact pin `pg: "8.23.1"` to the #67 `BASELINE_RANGES` guard (msg_e3582da9fa44). The guard still rejects ranges.
- **JSONB scope.** JSONB holds only document payloads: records, audit events, revision entries and request results. Tables that SQLite stores fully typed stay fully typed in PostgreSQL. That keeps round trips identical to SQLite and avoids duplicate sources of truth.
- **No IDENTITY columns.** These replace the round 7 design, because identity gaps would halt the archive (`ARCHIVE_SOURCE_GAP`).
- **`postgresHealth(authority, { timeoutMs = 2000 })`.** The optional, additive timeout means a hung database reports `ok: false` instead of blocking readiness.
- **`close()` drains a supplied pool too** (K2 wording). #136 should give the authority its own pool, not one shared with the migrator.
- **CI matrix.** The plan narrowed the issue's "matrix leg" to a service on the existing test job.
- **No K3 contract test here.** #137 owns "meta `clinic_id` is write-once" in the shared suite; this branch covers the PostgreSQL trigger in its integration test. After merge, the shared test runs on both adapters.

## Risks for later stories
- A write retry re-runs the whole callback, so callbacks must keep side effects outside it. Today `store.js`'s `project()` writes the JSON compatibility files inside a write callback; #137 removes that. With one writer lock, a serialization retry needs a conflict with another SERIALIZABLE transaction, and every writer is already serialized, so in practice retries are rare.
- JSONB rejects `\u0000` inside strings; SQLite TEXT accepts it. #141's migration should check for it.

## Verification
- Failing-first: evidence/failing-first-round7.log (Codex) and evidence/failing-first-round8.log. That run had 47 tests and 5 failures; details in tasks.md.
- PostgreSQL adapter tests, 10 consecutive runs: 30/30 each.
- `npm test` with `VET_PG_TEST_URL` on local postgres:16 (`--test-concurrency=2`): 1047 tests, 1046 pass, 0 fail, 1 existing todo (evidence/postgres-green.log).
- `npm test` without it: 1024 tests, 1022 pass, 0 fail, 1 explicit skip (PostgreSQL), 1 existing todo.
- `npm run test:eval -- --replay`: 36 cases, capture 100%, safety 100%. `--suite rx --replay`: 24 cases, all thresholds pass.
- `npm run test:archive`: 16/16. `actionlint`: clean. `node scripts/audit-gate.js`: exit 0, no new advisories.
- Browser and Docker suites: not required for this story (no UI or Compose change).

## Changed files
`lib/storage/postgresAuthority.js` (new), `lib/storage/migrations/pg/001-authority.sql` (new), `lib/storage/authorityPort.js` (docs), `test/postgres-authority.test.js` (new), `test/storage-contract/postgresFactory.js` (new), `test/storage-contract/authority.test.js` (one contract test), `test/dependency-security.test.js` (approved pin), `package.json`, `package-lock.json`, `.github/workflows/ci.yml` (test-job service), `.env.example` (`VET_PG_TEST_URL`, commented), `specs/135-postgres-adapter/*`.

## Completion
Nothing in the story is left undone. The local container was stopped after the runs.
