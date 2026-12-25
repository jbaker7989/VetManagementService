# Tasks and acceptance mapping (#140)

- [x] Read the constitution, the round 9 plan (#140, K1, K4) and issue #140.
- [x] Clarify scope with the coordinator (msg_7494c1e0e6d3, answered msg_a67861032c23). Approved: one line in
      `lib/store.js`, the `createStore` call in `scripts/restore.js`, `lib/archive/retained.js` (scope helper and
      awaited source calls), and `acquireLock` as an authority-level method in `AUTHORITY_METHODS`.
- [x] Write the spec and plan, then the failing tests before any implementation.
- [x] Record the failing-first run (below).
- [x] Schema: SQLite DDL, PostgreSQL `002-snapshots-archive-alerts.sql` (AC1).
- [x] Port: 11 transaction operations in `AUTHORITY_TX_METHODS`, `acquireLock` in `AUTHORITY_METHODS`, on both
      adapters, plus the `lib/storage/select.js` forwarder (AC9).
- [x] `lib/backups.js` storage through the port, legacy file import, quarantine (AC2–AC4).
- [x] `lib/archive/checkpoint.js` database location and lock, `lib/archive/alerts.js` outbox, and
      `lib/archive/authorityRetainedSource.js` (AC6–AC7).
- [x] Wire `scripts/archive.js`, `scripts/restore.js` and `lib/store.js` (AC5, AC8).
- [x] Adapt the existing tests that read snapshot or checkpoint FILES directly (list in converge.md).
- [x] Docs: production runbook backups and archive sections.
- [x] Run every required suite with PostgreSQL; converge; one local commit.

| Level | Test | Acceptance |
|---|---|---|
| Unit | `test/snapshots-archive-db-unit.test.js` (7), SQLite. (1) A gzip row with a SHA-256, no snapshot files or index, and dedupe. (2) A tampered body is quarantined: never listed, restored or pruned. (3) Legacy files are imported, verified and renamed `.imported`, bad and foreign names stay, and a restart is idempotent. (4) A crash between the insert and the rename is finished. (5) The fenced lease is taken over only after expiry, and the old holder is fenced out. (6) The database checkpoint keeps state, pending body, lock and scopes without files. (7) The alerts outbox: value-free details, webhook retry of pending alerts, attempts, and emit never throws. | AC1–AC4, AC6, AC7 |
| Contract | `test/storage-contract/authority.test.js` (+4 contracts, plus the promise inventory), on SQLite (`npm test`) and PostgreSQL (`VET_PG_TEST_URL`). Covers snapshots (exact bytes, metadata-only listing, quarantine, delete), archive checkpoints per scope and clinic, the alerts outbox, and `acquireLock` (exclusive across authorities, per name, release lets another caller acquire, fences increase, argument validation). | AC1, AC6, AC7, AC9 |
| Integration | `test/snapshots-archive-db-integration.test.js` (2 per adapter), SQLite and PostgreSQL. (1) The real store and backups: snapshot, restore with a safety snapshot, and #80 pruning, with no files. (2) A real `runArchiveCycle` into the in-memory WORM archive, with the checkpoint, lock (a second holder gives `ARCHIVE_LOCKED`) and outbox in the database, verification, health, and a retained lane through the authority source. | AC2, AC3, AC6–AC8 |
| End-to-end | `test/snapshots-archive-db-e2e.test.js` (2): the real `scripts/restore.js` process. (1) SQLite: legacy files imported, then `list-snapshots`, `restore` and the safety snapshot. (2) PostgreSQL with `VET_STORAGE=postgres` on a throwaway database: list and restore from the `snapshots` table. | AC4, AC5 |
| Archive (Docker) | `npm run test:archive`: the real CLI against the Object Lock fixture, with the checkpoint, lock and alerts in the clinic database. The lost-checkpoint case deletes the `archive_checkpoints` rows. | AC6–AC8 |

## Failing-first evidence

Run before any implementation (Node 24, PostgreSQL 16 in Docker, `evidence/red.log`):

```
node --test test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js \
  test/snapshots-archive-db-e2e.test.js test/storage-contract.test.js test/postgres-authority.test.js
tests 67, pass 47, fail 20
  unit (7/7 fail): checkpointModule.databaseCheckpoints is not a function; authority.acquireLock is not a function;
    createAlertSink returned {} (no outbox); the legacy file was not imported (no .imported); a crash-resume was not finished
  contract, SQLite and PostgreSQL (5 each): "every transaction operation returns a promise" (inventory mismatch);
    tx.insertSnapshot / tx.getArchiveCheckpoint / tx.insertAlert is not a function; authority.acquireLock is not a function
  integration: ERR_MODULE_NOT_FOUND lib/archive/authorityRetainedSource.js
  e2e SQLite: list-snapshots did not import the legacy file (no snapshot-<id>.json.imported)
```

Fixture correction after the red run: two unit tests and the PostgreSQL e2e first failed with "No patient with id p1".
The fixtures created new patients with an explicit id, and the store treats that as an update. They now create
patients without an id and compare names. The fixtures were fixed during implementation, so for these three tests
the recorded red failure is the fixture error, not the missing behaviour. Their other assertions (rows in `snapshots`,
no files, restore from PostgreSQL) were never seen to fail before the implementation.
