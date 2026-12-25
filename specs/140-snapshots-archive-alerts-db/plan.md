# Plan: #140 DB-07

## Schema (K1)
- **SQLite** (additive DDL in `lib/storage/sqliteAuthority.js`):
  - `snapshots(id PK, created_at, trigger, patients, visits, clinic_id, sha256, quarantined, body BLOB)`
  - `archive_checkpoints(scope, clinic_id, state, pending_body BLOB, pending_sha256, updated_at, PK(scope, clinic_id))`
  - `alerts(seq PK, alert, severity, clinic_id, at, details, delivery, attempts, last_attempt_at)`
- **PostgreSQL:** `002-snapshots-archive-alerts.sql` with the same tables, using `bytea` and `jsonb`. `alerts.seq` is
  allocated as max + 1 under the writer lock, like the other logs.
- None of these tables is append-only. Snapshots are pruned, and alert delivery state changes.

## Port
- **New transaction operations** (both adapters, `AUTHORITY_TX_METHODS`, contract suite):
  - `insertSnapshot(row)`, `listSnapshots()` (metadata only), `getSnapshot(id)`, `deleteSnapshot(id)`, `quarantineSnapshot(id)`
  - `getArchiveCheckpoint(scope, clinicId)`, `putArchiveCheckpoint({ scope, clinicId, state, updatedAt })`,
    `putArchivePendingBody({ scope, clinicId, body, sha256, updatedAt })`
  - `insertAlert(row)`, `listAlerts({ delivery, limit })`, `updateAlertDelivery(seq, { delivery, attempts, lastAttemptAt })`
- **New authority method** `acquireLock(name, { ttlMs })` returns `{ fence, lost, release() }`, or `null` while another
  holder has it. `name` is a token (`/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/`). `ttlMs` is 1000 to 3600000, default 60000.
  - **SQLite:** a `leases` row of kind `exclusive-lock`. The fence increments on every take, a heartbeat at ttl/3 renews
    it, and another caller can take it over only after `expires_at`.
  - **PostgreSQL:** `pg_try_advisory_lock(hashtextextended('<schema>:<name>', 0))` on a dedicated pool client. `release()`
    unlocks and releases the client. Process exit closes the session, and `close()` releases held locks first.
  - The `lib/storage/select.js` lazy wrapper forwards it.

## Backups (`lib/backups.js`, storage only, K4)
- The authority comes from the `authority` option. `lib/store.js` passes it, and callers that pass a full store use
  `store.backups.authority`. The backups object exposes `authority`.
- **Snapshot:**
  1. Read the state (one read transaction) and build the gzip body and its SHA-256.
  2. In one write transaction: list metadata, allocate a strictly increasing id, insert, apply `snapshotsToPrune`
     (unchanged), and delete the pruned rows.
- **Read:** gunzip and parse after a hash check. On failure, `quarantineSnapshot` runs and the read throws `Invalid snapshot`.
- **Import:** once per instance, before the first snapshot or listing, serialized per directory as before.
- **Restore and revert:** unchanged logic, safety snapshot via `beforeApply` (outside the write transaction).

## Archive
- `lib/archive/checkpoint.js` adds a database location (`databaseCheckpoints(authority)`) and `checkpointScope(location, ...parts)`.
  - Every existing function accepts a directory string (the isolated file journal, still used by unit tests) or a
    database location. `delivery.js` and `reconcile.js` are unchanged.
  - Database `openCheckpoint` takes `acquireLock('archive.<clinic>.<scope>')`. It gives `ARCHIVE_LOCKED` when the lock is
    held, and commit refuses when the lease was lost.
- `lib/archive/retained.js`: `retainedCheckpointDir` uses `checkpointScope`, and source calls are awaited (approved).
- **Retained source:** a new `lib/archive/authorityRetainedSource.js` reads `agent_messages` and
  `controlled_substance_log` through the authority (`listAgentMessages`, `listControlledSubstances`), mapped to the
  same allowlisted columns.
- `lib/archive/alerts.js`: `createAlertSink({ authority, webhookUrl, file, timeoutMs })` with outbox insert and
  delivery of pending alerts (at most 20 per emit, failed after 10 attempts).
- `scripts/archive.js`: the store uses `configuredAuthority()`. Checkpoints, the outbox and the retained source use the
  store's authority. `checkpointDir` becomes optional and is ignored.

## CLI
`scripts/restore.js`: `authority: configuredAuthority()` on `createStore` (approved, that line only).

## Docs
`docs/devops/production-runbook.md`, backups and archive sections.
