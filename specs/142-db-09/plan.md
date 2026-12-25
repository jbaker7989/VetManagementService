# Plan: DB-09 retention and archive on PostgreSQL (#142)

## Inventory (current main, 1b0ab46)
- `lib/storage/retainedTables.js`: `RETAINED_TABLES`, `RETAINED_COLUMNS`, `minRetentionDays`, SQLite `openRetainedSource`.
- `lib/archive/authorityRetainedSource.js` (#140): retained source over any authority's read API. On PostgreSQL the
  archive CLI builds it on the **store's** authority, i.e. the app role (read+write). This is the gap DB-09 closes.
- `lib/storage/postgresAuthority.js` `migratePostgres`: grants the app role and revokes UPDATE/DELETE/TRUNCATE on
  `APPEND_ONLY_TABLES`; no reader role exists.
- `scripts/archive.js` `openRetained`: SQLite read-only file reader, or the store authority on PostgreSQL.
- `test/retention-integration.test.js`: #53 grep guard over `.js` files only.

## Design
1. **Inventory (one module).** `lib/storage/retainedTables.js` gains, without touching existing exports:
   - `ARCHIVE_READER_ROLE = "vetscribe_archive_reader"`.
   - `ARCHIVE_READER_TABLES`: the frozen allowlist `[agent_messages, controlled_substance_log, audit_events, meta,
     schema_migrations]`, each with a purpose (`retained`, `audit`, `binding`, `migrations`).
   - `RETENTION_INVENTORY`: every append-only table classified (`retained-5y` for the two retained tables, `audit`,
     `history`), all with `purge: false`.
   - `retentionProblems({ appendOnlyTables })`: unknown/unclassified append-only tables, retained tables that are not
     append-only, a retained entry that is not five years, a purge rule. Returns `[]` when consistent.
2. **Grants.** New `lib/storage/archiveReaderGrants.js` `applyArchiveReaderGrants(client, { schema, role, appRole })`:
   validate identifiers; refuse role = app role or `current_user`; `REVOKE ALL` on all tables/sequences/schema; `GRANT
   USAGE` on the schema and `SELECT` on each allowlisted table. `migratePostgres` calls it inside its transaction (one
   added call and one option). No new SQL file (spec clarify 1).
3. **Reader source.** New `lib/archive/archiveReader.js`:
   - `readArchiveReaderConfig(env)`: validates `VET_ARCHIVE_READER_DATABASE_URL` (non-enumerable secret like
     `config.js`), reuses `pgPoolOptions` with a pool of 2.
   - `archiveReaderPreflight(query, { schema, clinicId })`: catalog-only checks with bound parameters (AC4).
   - `openArchiveReaderSource({ config | pool, schema, clinicId })`: a `createPostgresAuthority` on the reader pool and
     `createAuthorityRetainedSource` over it; `tables()`/`listRows()` run the preflight once first; `close()` drains.
     All failures become `ArchiveError` codes (new codes in `lib/archive/errors.js`).
4. **CLI.** `scripts/archive.js` `openRetained` uses the reader source when `VET_STORAGE=postgres`; `ARCHIVE_READER_*`
   codes exit 2; the reader is closed with `await`.
5. **Guard.** Extend the #53 grep guard to `.sql` migrations and new forbidden forms (AC6).
6. **Docs.** `docs/devops/archive-runbook.md` and `docs/devops/storage-authority.md`: role creation, grants, rotation,
   revocation, verification, and the limits.

## Shared files touched (for integration)
- `lib/storage/postgresAuthority.js`: one import, one option and one call in `migratePostgres` (no tx changes; #138
  may add migrations/tx methods in other hunks).
- `lib/archive/errors.js`: five new codes. `scripts/archive.js`: `openRetained` and the error mapping.
- `test/retention-integration.test.js`: the #53 guard test (extended in place).
- No `package.json`, migration registry or `scripts/db-migrate.js` change is needed: `db:migrate` gets the default role.

## Tests (TDD, each RED before code)
| Level | File | Proves |
|---|---|---|
| Unit | `test/archive-reader-unit.test.js` | exact retained inventory and five-year policy; reader allowlist; every append-only table classified, no purge rule; `retentionProblems` rejects unknown/unclassified/drifted entries; reader config secrecy and URL validation; preflight decisions from a fake catalog (missing, revoked, drift, privileged, wrong schema, missing column, clinic mismatch, query failure) with value-free errors; extended SQL grep guard. |
| Integration | `test/archive-reader-integration.test.js` (PostgreSQL) | real migrator/app/reader roles: reader SELECT on allowlist only; INSERT/UPDATE/DELETE/TRUNCATE/DDL denied for reader, UPDATE/DELETE/TRUNCATE denied for app; unrelated tables and a second clinic schema unreadable; reader source reads exact rows and verifies chain hashes; revoke → `GRANT_MISSING`; extra grant → `GRANT_DRIFT`; replay heals drift; app role as reader → `PRIVILEGED`; wrong clinic → `CLINIC_MISMATCH`; dropped column → `SCHEMA_DRIFT`; no rows; concurrent sources; explicit missing role and role = app role refused. |
| E2E | `test/archive-reader-e2e.test.js` (PostgreSQL, `npm test`) | real `scripts/archive.js` with `VET_STORAGE=postgres` and a LOGIN reader: `health` reads retained counts through the reader; reader missing/revoked → exit 2 with code only; `run` with the reader as `DATABASE_URL` (denied mutation) exits nonzero, safe output, rows unchanged; no password ever printed. |
| E2E (provider) | `test/archive/archive-reader-pg.archive.test.js` (`npm run test:archive` + `VET_PG_TEST_URL`) | real `run` → `verify` export of seeded retained rows through the reader identity into the Object Lock fixture: exact counts, IDs and chain integrity. |
