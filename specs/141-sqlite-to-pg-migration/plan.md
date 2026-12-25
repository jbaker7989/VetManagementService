# Plan: #141 DB-08

## Files (plan scope)
- `lib/storage/tables.js` (new): the K2 registry, canonical row mapping and the incremental chain verifiers.
- `scripts/migrate-sqlite-to-pg.js` (new): argument parsing, `migrateSqliteToPg()` (library) and `runMigrateCli()`.
- `package.json`: the `migrate:sqlite-to-pg` script.
- `docs/devops/production-runbook.md`: the cutover section. `docs/devops/storage-authority.md`: registry and tool.
- Tests (new): `test/migrate-sqlite-to-pg-{unit,integration,e2e}.test.js` and `test/helpers/migrationFixture.js`.
- No schema changes (K1), no new HTTP routes and no new environment variables.

## Design
- **Registry entries** carry `name`, `primaryKey`, `order`, `appendOnly`, `chain`, and the PostgreSQL `columns` with their `json` and `integers` sets.
  - SQLite select and order expressions are listed where they differ: `catalog_flags` uses `rowid` for `position`.
  - Row mappers turn either side's row into the same canonical row (PostgreSQL column names, parsed JSON, numeric integers).
  - `records.patient_id` and `status` are derived from the document exactly as the adapter derives them.
- **Order:** the logs first (`audit_events`, `revisions`), then the records and the other tables. `catalog_flags` comes before `catalog_flag_acks` (foreign key), and `meta` comes last (upsert).
- **Source.** `DatabaseSync(file, { readOnly: true })`, `BEGIN` for one snapshot, then `quick_check`, the registry check and `migration_completed_at`.
- **Target.** One connection, `SET search_path`, and a session `pg_try_advisory_lock` per schema (`TARGET_BUSY` if it is held). Then the checks:
  - the applied `schema_migrations` against the shipped files
  - every registry table and `chain_heads` exist
  - the schema-version keys
  - the clinic
  - emptiness, or the tool's own `sqlite_migration` state for the same clinic and source (`migration_completed_at`)
- **Copy.** Keyset pages of `--batch-size` rows (1 to 2000, so a multi-row INSERT stays under PostgreSQL's parameter limit). Each batch is one SERIALIZABLE transaction, which:
  - locks `chain_heads`, as the adapter's writers do
  - inserts the rows and moves the chain head
  - saves the progress
- **Resume.** Before continuing a table, both sides up to the recorded key must have the recorded count and equal checksums, and the target must hold no rows beyond the key.
- **Verify.** Count and SHA-256 per table, chain verifiers over the target rows, `chain_heads` against the last hashes, the clinic binding, and the optional archive check (`scripts/archive.js verify` as a child process).
  - `completedAt` is saved only after a clean verification. After that, re-runs only verify.
- **Text keys** are ordered byte-wise on both sides (SQLite `BINARY`, PostgreSQL `COLLATE "C"`).
- **Output.** A JSON report. The exit codes are 0 ok, 1 usage, 2 refused, 3 verification failed, 4 unavailable. Errors are reduced to fixed codes, and the URL is never printed.

## Test levels
- **Unit, no PostgreSQL:**
  - the registry equals the SQLite schema, and the append-only flags match the adapter
  - canonical equality across shapes
  - the chain verifiers
  - argument validation without echoing the URL
- **Integration, `VET_PG_TEST_URL`:** the tool against a contract schema as the app role. It covers round trip, idempotency, tampering, resume, dry run, refusals and archive.
- **End-to-end:** the CLI refuses an unknown table before contacting the target (no PostgreSQL needed). With PostgreSQL, `npm run migrate:sqlite-to-pg` covers dry run, migrate, re-verify, the app store on PostgreSQL, and tampering (exit 3).
