# Converge: #142 DB-09 retention and archive on PostgreSQL

Base `origin/main` 1b0ab46. Node v24.20.0, PostgreSQL 16.x (`postgres:16` Docker, throwaway), Versity S3 Gateway
v1.12.0 Object Lock fixture (`npm run test:archive`). Synthetic data only.

| AC | Result | Evidence |
|---|---|---|
| AC1 reader identity | Met. On PostgreSQL `scripts/archive.js` (`run`, `health`, `reconcile`) builds the retained source with `openArchiveReaderSource` on `VET_ARCHIVE_READER_DATABASE_URL`. That is a `createPostgresAuthority` on the reader's own pool, read only through `authority.read` (`listAgentMessages`, `listControlledSubstances`, `getMeta`) via the unchanged `createAuthorityRetainedSource`. The store's app authority is no longer used for retained rows. | integration 2, 3; e2e 1 (`health` through the reader; the app URL as reader is refused); provider e2e (`run` → `verify`) |
| AC2 policy unchanged | Met. `RETAINED_TABLES`, `RETAINED_COLUMNS`, `RETAINED_ID_COLUMN`, `RETAINED_TIME_COLUMN`, `minRetentionDays` and the policy checks are byte-for-byte unchanged (additions only in `retainedTables.js`). | unit 1; provider e2e (1827-day classes); existing `retention-*` suites |
| AC3 least privilege | Met. `applyArchiveReaderGrants` runs inside the `migratePostgres` transaction after the app grants: `REVOKE ALL` on tables, sequences and schema, then `USAGE` on the schema and `SELECT` on `ARCHIVE_READER_TABLES` only. The default role is skipped if absent; an explicit missing role, the app role, the migrating role or a superuser is refused, and the migration rolls back. | unit 4; integration 1, 5 (exact `role_table_grants` after replays) |
| AC4 fail closed | Met. The catalog preflight (bound parameters, effective privileges including inherited roles and column grants) refuses `SCHEMA_DRIFT`, `PRIVILEGED`, `GRANT_MISSING`, `GRANT_DRIFT` and `ARCHIVE_CLINIC_MISMATCH` before any row; `NOT_CONFIGURED` without a URL. Exit 2 with the code only; query or login failure is `ARCHIVE_SOURCE_UNAVAILABLE` (exit 4). | unit 5; integration 4, 5; e2e 1, 2; provider e2e (revoked grant → exit 2) |
| AC5 append-only for both roles | Met. As the real roles: reader and app get `42501` on `UPDATE`/`DELETE`/`TRUNCATE` of both retained tables and `audit_events`; reader also on `INSERT`, `CREATE`, `GRANT`; the owner hits the `append_only` trigger. Digests (seq, ids, content, prev_hash, hash) are unchanged. Through the CLI, `run` and `db:migrate` with the reader identity fail with a code and change nothing (rows, checkpoints, grants). | integration 1; e2e 2 |
| AC6 no purge, guard on SQL | Met. `RETENTION_INVENTORY` classifies every `APPEND_ONLY_TABLES` entry, all `purge: false`; `retentionProblems` refuses unclassified, non-append-only, weakened or purge entries. The #53 grep guard now scans `.sql` migrations and also forbids `TRUNCATE`, `DROP TRIGGER … ON`, schema-qualified names, and any destructive `GRANT` on a retained table, with planted-statement self-checks. | unit 3; `test/retention-integration.test.js` grep guard |
| AC7 secrecy, safe errors | Met. The reader config keeps the URL non-enumerable (`JSON`, spread, `inspect` show none); config errors are codes. CLI outputs never contain passwords, URLs, the database name, message content or the DEA number. | unit 6; integration `refusedWith` (message and stack); e2e 1, 2 |

## Decisions and deviations
- **No new SQL migration file** (spec clarify 1): grants are runner-applied like the app grants, so a replay re-asserts
  them, and `004` stays free for #138. No change to `package.json`, `scripts/db-migrate.js` or a migration registry.
- **Shared-file touches for integration:** `lib/storage/postgresAuthority.js` (one import, one option, one call in
  `migratePostgres`), `lib/archive/errors.js` (five codes), `scripts/archive.js` (`openRetained`, awaits, exit mapping),
  `test/retention-integration.test.js` (guard), `.env.example` (one commented variable), three runbooks.
- **Order in `run` is unchanged:** the audit lane runs first, then the retained source is opened and checked. A reader
  refusal therefore exits 2 after the audit lane's own cycle.
- **Not done (follow-up candidates):** the bundled Compose `deploy/postgres-init.sh` creates only `vetscribe_app`; the
  reader role is a documented operator step (production runbook). The concurrent-export case is covered by concurrent
  reader sources plus the existing #140 archive lock tests, not by a new two-archiver test.

## Test results
RED (before any implementation, `evidence/red.log`):
- `node --test test/archive-reader-unit.test.js`: fail (`ERR_MODULE_NOT_FOUND` lib/archive/archiveReader.js).
- `node --test test/archive-reader-integration.test.js` (PostgreSQL): fail (same missing module).
- `node --test test/archive-reader-e2e.test.js` (PostgreSQL): 2/2 fail. Without a reader URL `health` exits 0 (expected
  2): main silently reads retained rows as the app role. A write-granted reader is not refused (exit 4, expected 2).
- `npm run test:archive -- --test-name-pattern db09`: db09-archive fails (revoked reader still exports: exit 0, expected 2).

GREEN (`evidence/green.log`):
| Command | Result |
|---|---|
| `node --test test/archive-reader-unit.test.js` | 6/6 |
| `VET_PG_TEST_URL=… node --test test/archive-reader-integration.test.js` | 5/5 (4 repeated runs) |
| `VET_PG_TEST_URL=… node --test test/archive-reader-e2e.test.js` | 2/2 |
| `VET_PG_TEST_URL=… npm run test:archive` | 17/17 (includes db09-archive) |
| retention-integration / -unit / -e2e, snapshots-archive-db integration and e2e, storage-contract, postgres-authority, envExample, runbook | all pass (7, 6, 1, 4, 2, 26, 39, 2, 5) |
| `VET_PG_TEST_URL=… npm test` | 1219 tests: 1217 pass, 1 todo (#131), 1 fail |

The one full-suite failure is `durable-state-integration` "two processes cannot both settle one proposal" (#139,
SQLite only, timing-sensitive). #142 does not touch it, and it passes 3/3 when run alone. `git diff --check` is clean.
# Combined Codex validation

See [the batch validation record](../integration-138-142-131/converge.md) for exact acceptance mappings, historical
RED inspection, final 1273/1273 SQLite/PostgreSQL Node results, real combined migration-004/reader-grant replay and
rollback tests, 384/384 integrated focused checks, local Object Lock archive 17/17, Docker 25/25 and safe provider
boundaries. Publication and exact-head CI evidence are linked from the integration PR and issue #142.
