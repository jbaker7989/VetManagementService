# #141 DB-08: Migration tool and cutover

**Story:** As an operator, I want to move an existing SQLite deployment to PostgreSQL with proof that nothing was lost or altered.
**Feature:** #133 DB-001 · **Depends on:** DB-02 (#135), DB-04 (#137) · **Plan:** round 9, `docs/product/02-planning-and-alignment/plan-dev-round-9.md` (K2 is owned here).

## Requirements and acceptance criteria

- **AC1 Command.** `npm run migrate:sqlite-to-pg -- --from <sqlite file> --to <DATABASE_URL> [--dry-run]` (`scripts/migrate-sqlite-to-pg.js`).
  - It reads the source read-only and never writes it.
  - It copies every registry table in key order. Ids, sequences, timestamps, revision history and hash-chain values are preserved exactly.
- **AC2 Resumable and idempotent.** Per-table progress is kept in the target's meta. A re-run verifies the rows already copied, then skips them. A dry run writes nothing.
- **AC3 Verification.** The run fails on any mismatch, with a value-free report naming the table and the check. The checks are:
  - per-table row counts
  - per-table SHA-256 of canonical rows
  - full verification of the audit, agent-message and controlled-substance chains on the target
  - `clinic_id` binding equality
  - optionally, an archive `verify`
- **AC4 Refusals.** The tool refuses:
  - an unknown source table (K2)
  - a non-empty target that belongs to another clinic
  - a target schema older than the source
- **AC5 K2 registry.** `lib/storage/tables.js` lists every authority table with its primary key, its copy order column, whether it is append-only, and its hash-chain verifier where it has one.
- **AC6 Runbook.** The cutover covers: stop the service, final snapshot, migrate, verify, switch `VET_STORAGE`, smoke test (`scripts/smoke-prescription.js`), reopen. Rollback means switching back to the untouched SQLite file before any new writes.

## Clarify

- **Audit "hash chain".** The authority's audit log has no stored per-row hash, unlike agent messages and the controlled-substance log. Its chain check on the target therefore covers three things:
  - sequences are contiguous from 1, which is the invariant the archive halts on
  - each event body's `eventId`, `requestId` and `action` match their columns
  - the per-table SHA-256 matches the source
- **Target role.** The tool connects with `DATABASE_URL`, the `vetscribe_app` role. That role may INSERT into append-only tables, so the target needs no extra privileges. The schema must already be migrated by `npm run db:migrate`.
- **Non-empty target.** A target this tool did not start must be empty: only schema seeds and, at most, the same clinic binding. A non-empty target of the *same* clinic is also refused (`TARGET_NOT_EMPTY`), because merging two histories cannot be verified.
- **Schema versions.** `*_schema_version` meta keys describe each database's own schema. They are compared (target ≥ source), never copied.
- **Re-run after completion.** It only verifies. It never copies rows the source gained afterwards, because the runbook requires the service to be stopped.
- **The URL** may also come from `DATABASE_URL`, which keeps the password out of `ps` and shell history. `--to` takes precedence.

## Scenarios

1. A populated, clinic-bound SQLite store is migrated. The PostgreSQL authority returns identical data through every port read. New writes continue the audit sequence and the agent-message chain.
2. Running the migration again copies nothing and changes nothing.
3. A target row is edited or deleted, including behind the append-only triggers. The run fails with `{ table, check }` problems (`count`, `checksum`, `chain`, `head`) and no values.
4. A run crashes after some batches. The re-run resumes and completes. If an already-copied row was changed, the re-run stops with `resume` and copies nothing more.
5. A dry run reports the planned rows and leaves the target unchanged.
6. Each refusal stops the run before any row is copied: `SOURCE_UNKNOWN_TABLE` (decided before the target is contacted), `TARGET_OTHER_CLINIC`, `TARGET_NOT_EMPTY` and `TARGET_SCHEMA_OLDER`.
7. A failing archive verify fails the migration, and so does an archive that holds events the target lacks.
