# Spec: DB-07 snapshots, archive state and alerts in the database (#140)

**Feature:** #133 DB-001 PostgreSQL storage · **Depends on:** DB-02 (#135) · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-9.md` (#140, K1, K4)

## User story
As a clinic operator, I want the last file-based operational state (point-in-time snapshots, the audit archive
checkpoint, its pending batch and lock, and archive alerts) to live in the clinic database. Then a PostgreSQL
deployment needs no shared volume for recovery or archiving, and SQLite and PostgreSQL behave the same way.

## Acceptance criteria
- **AC1 Snapshot table.** A `snapshots` table on both adapters holds the gzip-compressed JSON body (`BLOB` on SQLite,
  `bytea` on PostgreSQL), with `id`, `trigger`, `created_at`, the patient and visit counts, the clinic id and a SHA-256 of
  the stored body. SQLite gets additive DDL. PostgreSQL gets `lib/storage/migrations/pg/002-snapshots-archive-alerts.sql` (K1).
- **AC2 Snapshot storage through the port.** `lib/backups.js` writes, lists, reads and prunes snapshots only through new
  transaction operations. Listing never reads bodies. The id, ordering and pruning are decided in one write transaction.
- **AC3 Retention unchanged (#80).** Scheduled snapshots are kept by age (`BACKUP_RETENTION_DAYS`), safety snapshots by
  count (`BACKUP_MAX_SAFETY_SNAPSHOTS`), and `BACKUP_MAX_SNAPSHOTS` is the overall cap. The snapshot just written is never
  pruned. A row whose body fails its hash, gunzip or shape check is quarantined: it is never listed, restored or pruned.
- **AC4 File import.** On first use, every existing generated-name snapshot file in `backups/` is imported into the table.
  It is verified by hash after the insert (stored body hash, and the decompressed content equals the file content), then
  renamed `<name>.imported`. Files are never deleted. A file with bad content stays where it is, and the import reports
  counts only. A re-run after a crash between insert and rename verifies the existing row and finishes the rename.
- **AC5 Recovery CLI on both adapters.** `npm run restore -- list-snapshots|restore|revert` works against the database on
  SQLite and PostgreSQL (`VET_STORAGE`). The #53 prescription guard and the K4 decision logic are unchanged.
- **AC6 Archive state in the database.** The archive checkpoint, the pending batch body and the lock move to the
  `archive_checkpoints` table and a database lock. Nothing is written to `checkpointDir`. The lock is
  `authority.acquireLock(name, { ttlMs })`:
  - On SQLite it is a fenced lease row (in `leases`), renewed by heartbeat and taken over only after it expires.
  - On PostgreSQL it is `pg_try_advisory_lock` on a dedicated client. The lock drops on `release()` or when the process exits.
  - A second archiver gets `ARCHIVE_LOCKED`.
- **AC7 Alerts outbox.** Archive alerts are inserted into an `alerts` table (code, severity, clinic, time, value-free
  details, delivery state). Webhook delivery stays optional. When it is set, pending alerts are delivered and marked
  `delivered`, or keep `pending` with an attempt count until a bound, then `failed`. Emitting never throws.
- **AC8 Archive CLI on both adapters.** `scripts/archive.js` (run, health, reconcile) uses the configured authority for
  the store, the checkpoints, the lock, the outbox and the retained-table source.
- **AC9 Contract.** Every new transaction operation is in `AUTHORITY_TX_METHODS` and covered by the shared contract
  suite on both adapters. `acquireLock` is in `AUTHORITY_METHODS` and has contract coverage on both adapters.

## Out of scope
Changing the restore and revert decision logic (#90 owns it, K4). The migration tool's table registry (#141, K2).
Durable session state (#139).
