# Converge: #140 DB-07 snapshots, archive state and alerts in the database

| AC | Result | Evidence |
|---|---|---|
| AC1 snapshot table | Met. `snapshots(id, created_at, trigger, patients, visits, clinic_id, sha256, quarantined, body)`. `body` is `BLOB` on SQLite (additive DDL) and `bytea` on PostgreSQL (`002-snapshots-archive-alerts.sql`). The body is gzip JSON, and `sha256` covers the stored bytes. | contract "snapshots store exact bodies …", unit 1 |
| AC2 storage through the port | Met. `lib/backups.js` uses only `insertSnapshot`, `listSnapshots`, `getSnapshot`, `deleteSnapshot` and `quarantineSnapshot`. Listing reads metadata columns only. The id, the insert and pruning run in one write transaction. No snapshot file or `index.json` is written. | unit 1, integration 1, `backup-retention.test.js` "listSnapshots reads only metadata columns" |
| AC3 #80 retention | Met. `snapshotsToPrune` is unchanged: age for scheduled snapshots, count for safety snapshots, the overall cap, and the snapshot just written is kept. A body that fails its hash, gunzip or shape check is quarantined on read, and a quarantined row is never listed, restored or pruned. | all `backup-retention*.test.js`, unit 2 |
| AC4 file import | Met. On first use, each generated-name file is inserted, read back and verified (body hash, and the same patients and visits), then renamed `.imported`. The old `index.json` becomes `index.json.imported`. Nothing is deleted. Invalid and conflicting files stay, and an unchanged one is not parsed again. Unreadable files are tried again. A crash between insert and rename is finished. Logs give counts only. | unit 3–4, `backup-retention.test.js` permission test, retest 3, review "invalid timestamp", e2e SQLite |
| AC5 recovery CLI | Met. `scripts/restore.js` passes `configuredAuthority()`, so `list-snapshots`, `restore` and `revert` run on SQLite or PostgreSQL. The #53 guard and the K4 logic are untouched. | e2e SQLite and PostgreSQL, `backups.test.js` CLI tests, `storage-e2e` 15-D |
| AC6 archive state | Met. `databaseCheckpoints(authority)` keeps the state and the exact pending bytes in `archive_checkpoints`, one row per lane scope (`audit`, `retained/<class>`). The lock is `acquireLock('archive.<clinic>.<scope>')`. On SQLite it is a fenced lease with a heartbeat every ttl/3 (ttl 60 s), taken over only after expiry, and commit refuses once the lease is lost. On PostgreSQL it is `pg_try_advisory_lock` on a dedicated session, dropped on release, `close()` or process exit. A second archiver gets `ARCHIVE_LOCKED`. No files. | unit 5–6, contract "acquireLock …", integration 2, `test:archive` |
| AC7 alerts outbox | Met. Every alert is an `alerts` row (code, severity, clinic, time, value-free details, delivery state). The webhook is optional. Pending alerts are retried in order (at most 20 per emit) and marked `delivered`, or `failed` after 10 attempts. Without a webhook the delivery is `none`. Emitting never throws. | unit 7, contract "the alerts outbox …", integration 2 |
| AC8 archive CLI | Met. `scripts/archive.js` builds the store on `configuredAuthority()`. It takes the checkpoints, lock and outbox from that authority. On PostgreSQL the retained tables are read through the authority (`lib/archive/authorityRetainedSource.js`). On SQLite they still use the read-only file reader. `checkpointDir` is optional and ignored. | integration 2 (retained lane via the authority), `test:archive`, `retention-tester-retest` CLI health |
| AC9 contract | Met. 11 new transaction operations are in `AUTHORITY_TX_METHODS`, and `acquireLock` is in `AUTHORITY_METHODS`. All are covered by the shared contract suite on both adapters. | `test/storage-contract.test.js`, `test/postgres-authority.test.js` |

## Deviations (all approved by the coordinator, msg_a67861032c23)
1. **`lib/store.js`:** one line. The `createBackups` call passes `authority`, so the server's scheduled and shutdown
   snapshots go to the table.
2. **`scripts/restore.js`:** the `createStore` call gets `authority: configuredAuthority()`, plus its import. #90 edits
   the argument parsing in the same file, and the coordinator merges both.
3. **`lib/archive/retained.js`:** `retainedCheckpointDir` uses `checkpointScope`, so it accepts a database location.
   Source calls are awaited, so the async authority source works (sync sources still work). The unused `path` import
   is removed. `delivery.js` and `reconcile.js` are unchanged.
4. **`acquireLock` is an authority-level method, outside `AUTHORITY_TX_METHODS`.** A PostgreSQL advisory lock is
   session-level and outlives one transaction. It is in `AUTHORITY_METHODS` and documented in `authorityPort.js`.
   Consequences:
   - `lib/storage/select.js` (the lazy PostgreSQL wrapper) forwards it, one line. Without that, `assertAuthorityPort`
     rejects the PostgreSQL authority.
   - Two test doubles that implement the port (`test/async-authority-e2e.test.js`, `test/storage-selection-integration.test.js`)
     gained an `acquireLock` member.

## Other decisions
- **Existing archive checkpoint files are not imported.** The plan only requires the move. On the first database run,
  the archiver halts in `reconcile_required` at the first existing key, and `reconcile` rebuilds the checkpoint from the
  verified archive, which is the documented lost-checkpoint path. This is written up in the runbook.
- **The JSONL file alert sink is kept** as an optional extra copy (`alerts.file`), because the archive provider tests and
  existing operator configs use it. The outbox is always written when the store is reachable.
- **`createBackups` finds its authority** from the `authority` option, otherwise from `store.backups.authority`, otherwise
  from the store it opens itself. The returned object exposes `authority`, which the archive CLI uses to reach the
  store's authority without changing `lib/store.js` further.
- **No new tables are append-only.** Snapshots are pruned and alert delivery state changes, so `APPEND_ONLY_TABLES` is unchanged.
- **The authority retained source counts rows** by paging the existing `listAgentMessages` and `listControlledSubstances`
  operations (10 000 per page) in one read transaction. No new count operation was added.

## Existing tests adapted
They read or wrote snapshot or checkpoint **files**, which no longer exist.
- **Converted to database rows:**
  - `test/backups.test.js`: 3 tests, through `test/helpers/snapshots.js`.
  - `test/storage-e2e.test.js` 15-D: the foreign-clinic and invalid snapshots are now planted as rows.
  - `test/backup-retention.test.js`: 6 tests.
  - `test/retention-tester-retest.test.js`: the CLI health test writes the checkpoint rows.
  - `test/archive/archive-cli.archive.test.js`: "lost checkpoint" deletes the `archive_checkpoints` rows.
  - `test/postgres-authority.test.js`: `migrationVersion` is the newest shipped migration, not the constant 1.
- **Rewritten for the database mechanism:**
  - `backup-retention-retest3`: a transient error now hits the legacy import.
  - `backup-retention-review`, "failed index write": now a failed database write, then a retry.
  - `backup-retention-review`, "invalid index timestamp": now a legacy file with an invalid timestamp.
- **Removed** (replaced by a comment pointing at the database equivalent): `backup-retention-retest` "failed prune
  after the index commit" and `backup-retention-retest2` "repeated prune failures". Both tested file deletes after
  the index commit. The prune is now part of the snapshot's own transaction, so that failure mode no longer exists.

## Left for integration (K2)
- **`#141` table registry.** `snapshots`, `archive_checkpoints` and `alerts` need entries in `lib/storage/tables.js`:
  - `snapshots`: key `id`, order `id`.
  - `archive_checkpoints`: key `(scope, clinic_id)`.
  - `alerts`: key `seq`, order `seq`.
  - None is append-only and none has a chain verifier.
- **`docs/devops/archive-runbook.md`** still describes the file checkpoint lock. It is not in this story's file list.
  The production runbook archive section describes the new behaviour.

## Results (Node 24, PostgreSQL 16 in a throwaway Docker container, `VET_PG_TEST_URL` set)
| Suite | Result |
|---|---|
| `npm test` | 1110 tests: 1109 pass, 0 fail, 0 skipped, 1 todo (the existing Bash 3 note). The PostgreSQL contract, adapter, integration and e2e tests ran. |
| `npm run test:eval -- --replay` | PASS: capture 100.00%, safety 100.00%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases |
| `npm run test:archive` | 16 tests: 16 pass, 0 fail |
| `npm run test:docker` | 25 tests: 25 pass, 0 fail |

No browser tests were touched. No new HTTP routes and no new environment variables, so `ROUTE_INVENTORY` and
`.env.example` are unchanged. The archive CLI on PostgreSQL has no process-level test. Its library path (the real
`runArchiveCycle`, the database checkpoint, lock and outbox, and the authority retained source) is covered on
PostgreSQL by the integration test.
