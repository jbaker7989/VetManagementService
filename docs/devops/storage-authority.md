# Clinic storage authority and audit transaction (#15)

## What is authoritative

Each clinic volume (`agent-home/memory`, or `VET_DATA_DIR`) holds one transactional datastore,
`vetscribe.sqlite` (Node 24 built-in `node:sqlite`, WAL journal, `synchronous=FULL`, 5 s busy timeout).
It is the only authority for patients, visits, protected record revisions, request idempotency and
audit events.

| File | Role |
|---|---|
| `vetscribe.sqlite` (+ `-wal`, `-shm`) | Authority. Back up and restore all three together, with the app stopped. |
| `.storage-authority` | Cutover marker. If the database is missing while this exists, the store refuses to start rather than re-import stale JSON. |
| `.clinic-id` / `.clinic-id.migrated` | Legacy binding marker. Read only by `npm run migrate:legacy-json` (#209), which binds an unbound database to it; startup ignores it. The binding is database meta key `clinic_id`, write-once, enforced by triggers; mismatches fail readiness. |
| `patients.json`, `visits.json` | Legacy import inputs for `npm run migrate:legacy-json`, or explicit exports. Startup never reads them (#209), and mutations never rewrite them. |
| `backups/changes.jsonl` (`changes.1.jsonl`) | Compatibility export of protected revisions. Rotation trims only this file, never the authority. |
| `backups/snapshot-*.json` | Point-in-time snapshots of the authority (backups only). They now include `clinicId`. |
| `backups/legacy-import-<time>/` | Exact copies of the validated legacy JSON/change-log bytes taken by the one-time import (hash- and size-checked against the ledger). |

## One transaction per clinical change

`upsertPatient`, `upsertVisit` (and `mutatePatient`/`mutateVisit`, which also return the committed event)
run one `BEGIN IMMEDIATE` transaction that writes the record, the protected before/after revision, the
versioned audit event, and the request-idempotency row. If any of these fails, the whole transaction rolls
back and nothing is acknowledged.

- Events (`lib/auditEvents.js`, `schemaVersion: 1`) carry `eventId`, `sequence`, `timestamp`, `clinicId`,
  `actor`/`initiator`/`reviewer`, `action`, `target` and/or bounded `scope` (max 100 IDs), `outcome`,
  `requestId`, `causationId`, optional `runId`, allowlisted `metadata` (field names, counts, closed codes), and
  `protectedRevisionRef`. They never carry record values. The datastore rejects UPDATE and DELETE on events.
- Idempotency: the same `requestId` for the same normalized operation, by the same trusted principals
  (actor, initiator, reviewer) in the same bound clinic, returns the original record and event (`replayed: true`),
  including after a restart. Identities are checked against the bound clinic before any replay
  (`AUDIT_CLINIC_MISMATCH`). Any other principal reusing the key gets `REQUEST_CONFLICT` and never the stored result. The same `requestId` for a different operation fails with
  `REQUEST_CONFLICT` (409). Each request ID must belong to exactly one mutation; callers that make several
  mutations per HTTP request must derive one key per mutation.
- Actor clinic must match the bound clinic (`AUDIT_CLINIC_MISMATCH`). Missing actors are recorded as an explicit
  `unknown`, and local mode stays `anonymous`.

Crash consistency: if the process dies before `COMMIT`, there is no change. If it dies after `COMMIT` but before
revision projection, the change and its event are durable; only `backups/changes.jsonl` may lag, and the next
write or start repairs that revision export. Collection JSON is never repaired. A retry with the same `requestId` replays rather than duplicating.
Projection failures after commit use the `storage: compatibility projection deferred` operation label and never
reported as a failed mutation.

Without `--out`, the export goes to a new `backups/exports/<time>/` folder in the data directory. The source defaults
to `VET_DATA_DIR` or `agent-home/memory`, and `--data-dir` overrides it. The export refuses a data directory with no
database (it never creates one) and an `--out` equal to the data directory. Both collections come from one read transaction.
The CLI writes both files first, then commits `data.exported` (outcome `success`) with patient/visit counts and JSON
format. If a write fails (for example a full disk or an unwritable `--out`), it removes any partial file, commits
`data.exported` with outcome `failure` and a closed `reason` code (`permission_denied` or `storage_unavailable`, never
a path or value) and exits non-zero. If the success event cannot commit, the written files are removed.
It never changes clinical rows. Exported files contain clinical data and need the same protection as backups.

## One-time legacy JSON import (`npm run migrate:legacy-json`, #209)

The web server, the MCP server and the other operator CLIs read only the database. They never open
`patients.json`, `visits.json`, `backups/changes{.1,}.jsonl` or `.clinic-id`, so no replica depends on files in
its working directory. A data directory with no database starts as an empty clinic, even when those files are
present, and its new database records one zero-count `storage.migrate` event with an empty ledger.

A clinic that still has pre-#15 JSON imports it once, explicitly:

```sh
# 1. Stop every app and MCP process for this clinic. Keep a copy of the legacy directory.
# 2. Use the deployment's own settings (VET_STORAGE, DATABASE_URL, VET_DATA_DIR, VET_CLINIC_ID, VET_MODE).
npm run migrate:legacy-json -- --source <legacy data dir> --dry-run   # validate and show the decision
npm run migrate:legacy-json -- --source <legacy data dir>             # import
# 3. Start the server. Re-running the import is safe: it reports already_imported and changes nothing.
#    A run that overlaps another import (or starts just after a killed one) waits up to 6 s for its lock, then
#    proceeds as usual; only if the lock is still held after that is it refused (IMPORT_IN_PROGRESS, exit 2).
```

- **Source.** `--source` is a directory in the legacy layout: `patients.json`, `visits.json`,
  `backups/changes.1.jsonl`, `backups/changes.jsonl` and an optional `.clinic-id`. It may be the data directory
  itself. Every file is validated (`validateStoredCollection`, duplicate IDs, change-log lines, a regular,
  well-formed marker) before any storage is opened. Source files are never modified or renamed.
- **Destination.** The configured authority: PostgreSQL with `VET_STORAGE=postgres` and `DATABASE_URL`, otherwise
  SQLite in `--data-dir` (default `VET_DATA_DIR` or `agent-home/memory`). Production requires an explicit
  `VET_STORAGE`. Retained copies go to `<data dir>/backups/legacy-import-<time>/` for both backends.
- **One transaction.** Records, `legacy` revisions, one `storage.migrate` event (`patientCount`, `visitCount`,
  `changeCount`, `source: "migration"`), the cutoff and the ledger (`migration_provenance`: source names,
  SHA-256, sizes, counts, retained folder, event ID) commit together. The retained copies are the exact
  validated bytes, written and verified against the ledger before the commit. An unbound database is bound
  in the same transaction to the agreed clinic.
- **Decisions** (re-made inside the write transaction):

  | Situation | Outcome | Exit |
  |---|---|---|
  | Empty destination (new, or created by an earlier start) | `imported` | 0 |
  | Same `patients.json`/`visits.json` (names and SHA-256) already in the ledger | `already_imported`, nothing written | 0 |
  | `--dry-run` | `would_import` or `already_imported`; nothing imported or retained, and no database is created (opening an existing database may repair its compatibility projection, as any open does) | 0 |
  | A different source already imported | `refused (ALREADY_IMPORTED_DIFFERENT)` | 2 |
  | Destination has records or revisions that were not imported | `refused (TARGET_NOT_EMPTY)` | 2 |
  | Source marker, `--clinic-id`/`VET_CLINIC_ID` and database binding disagree | `refused (CLINIC_MISMATCH)` | 2 |
  | No `patients.json` or `visits.json` in the source | `refused (NO_SOURCE)` | 2 |
  | The import lock is still held or SQLite write contention keeps the command from claiming it after a 6 s wait | `refused (IMPORT_IN_PROGRESS)`, no legacy data imported or staging directories removed; run it again | 2 |
  | A fresh import cannot open the backup directory for its retention sync | `refused (BACKUP_DIR_UNUSABLE)`; restore directory permissions and rerun | 2 |
  | Malformed source file or marker | `refused (SOURCE_INVALID)` / `refused (SOURCE_MARKER_INVALID)` | 2 |
  | Usage or configuration error | usage text | 1 |
  | Storage error, including a failed commit or retention cleanup | `failed (<code>)`; check the diagnostics and retained-copy guidance below before retrying | 1 |

- **Diagnostics.** The outcome line shows counts or a code. Text mode can add retention cleanup and stale staging
  lines. `--json` includes the outcome and any diagnostics in one object. Output excludes paths, record values,
  clinic identifiers, connection strings and driver messages.
- **Stale staging directories (#293).** Retention stages copies in a hidden `backups/.legacy-import-staging-*`
  directory and renames it into place once verified, so an import killed mid-copy can leave one behind. Every run
  counts those older than 1 hour (by modification time). A non-dry run takes the destination's import lock
  (`legacy-json-import`: a lease on SQLite, an advisory lock on PostgreSQL) after the readiness check and holds it
  through retention and commit. It waits up to 6 s, including time spent retrying SQLite writer contention during
  readiness or lock acquisition. SQLite refreshes the holder's lease before its write transaction releases the writer
  lock. After a process is killed its SQLite lease expires within 5 s, so an immediate rerun can wait it out.
  The command removes stale entries while holding the lock, before it stages its own copies. A dry run only
  reports. The count is an extra line (`legacy-json import: removed N stale staging directories older than 1h`, or
  `found N ... (removed M)` when some could not be removed or this is a dry run) or `staleStaging: { found, removed,
  minAgeMs }` in the JSON object. Younger ones are left for a later run, because an older build or a direct caller
  that does not take the lock could still be filling one. A missing `backups/` has nothing to check and adds no line,
  and an entry removed while the sweep runs is skipped. If the directory or an entry cannot be read (permission
  denied), the command reports `legacy import: could not check for stale staging directories` or
  `staleStaging: { checked: false, reason: "unreadable" }` in JSON and continues. The incomplete sweep leaves candidates
  for a later run. A dry run or a rerun of the same imported source can still succeed. Fresh retention requires opening
  and syncing its backup directory on filesystems that support directory sync.
- **Retained copies** go into a directory each attempt creates exclusively (`legacy-import-<time>-<random digits>`).
  After a known rollback or when another import wins, the attempt removes its own published directory and syncs
  the backup directory. The ledger's retained copy is kept. If the commit outcome cannot be read, the attempt's
  copy is kept for recovery.
- **Retention cleanup warning (#328).** `legacy-json import: a retained copy may remain; see the runbook` means
  removal or the sync needed to persist removal failed. JSON mode reports the same message in `retentionCleanup`
  and the command exits nonzero in either mode. Once no import is running, check the destination's
  `migration_provenance` ledger and inspect its backup directory. Keep the directory named in the ledger and
  reconcile any extra `legacy-import-*` copies before retrying or running the retained-history import. If the
  ledger is unavailable, keep the copies until the commit outcome is known. A retry uses the ledger to decide
  whether to import and the stale-staging sweep handles hidden staging directories only.
- **Started the server first?** Its database is empty, so the import still runs. If staff already created records,
  the import refuses (`TARGET_NOT_EMPTY`); restore the empty volume or contact the release owner.

## Readiness and audit health

`checkReady()` (used by `/readyz` and `/health`) opens the authority (a new SQLite database starts empty), validates both collections,
runs `PRAGMA quick_check`, checks the clinic binding, and proves a write lock with a rolled-back write. It
also checks that the data and backup directories are writable. `getAuditHealth()` returns
`{ status: "ok"|"unavailable", schemaVersion, lastSequence, eventCount, clinicBound }` and never returns
paths or error text.

## Operator commands

Stop the app before `restore` or `revert`. Listing, export and verify are safe while it runs.

```bash
npm run export -- --format json --out <dir> [--data-dir <dir>] # explicit consistent JSON export, data.exported counts
npm run restore -- verify                    # integrity, clinic binding, audit health
npm run restore -- list-snapshots
npm run restore -- list-changes              # each change shows event=<eventId>
npm run restore -- export-events [--after N] # NDJSON ordered by sequence; consumers dedupe by eventId
npm run restore -- restore <snapshot-id>     # one recovery transaction + storage.restore event
npm run restore -- revert <change-id> [--force]   # <change-id> is the event's protectedRevisionRef
```

Restore validates the snapshot (shape, rows, duplicate IDs) and its `clinicId`, saves a safety snapshot, then
replaces both collections in one transaction that also records a protected `restore` revision and a
`storage.restore` event. Revert records `<type>.revert` with `causationId` set to the reverted change's event.
Prior audit events are never removed.

## Rollback to a pre-#15 build

Stop the service. Keep `vetscribe.sqlite*`, `.storage-authority` and `backups/`. Export the current records
(`npm run export -- --format json --out <dir>`, then place the exported files in the old build volume) and the events
(`export-events > events.ndjson`). An older binary would read only the JSON and would not see or extend the
durable audit history. Document that coverage gap before pointing an old build at the volume. Never delete the
database to "go back".

## Cloud / managed SQL

`lib/storage/authorityPort.js` defines the port that `createStore` uses (`ready`, `read`, `write`, `probeWrite`,
`close`, plus transaction operations). A managed SQL adapter can be passed as `createStore({ ..., authority })`
without changing callers. It must provide the same single-transaction, serializable-write and append-only event
guarantees.

#180 HA-04 adds the durable-state table `chat_transcripts` (PostgreSQL migration `007`) and the `turn` lease kind;
see [chat-transcripts.md](chat-transcripts.md) for payload, retention and the sweep.

## PostgreSQL (DB-001, #136)

`VET_STORAGE=postgres` selects the PostgreSQL adapter (`lib/storage/postgresAuthority.js`, #135) in place of the
SQLite file. `lib/storage/config.js` validates the settings at startup (`DATABASE_URL`, `VET_PG_POOL_MAX`,
`VET_PG_STATEMENT_TIMEOUT_MS`, `VET_PG_IDLE_TIMEOUT_MS`, `VET_PG_SSL`; see `.env.example`). An invalid value stops
startup, and TLS (`require` or `verify-full`) is mandatory when `VET_CLINIC_ID` is set. `lib/storage/select.js`
builds one pool per process and hands it to `createPostgresAuthority`. The web app and the MCP server use the same
selection. Unset or `sqlite` leaves the SQLite authority exactly as described above.

**Production is PostgreSQL only (DEP-06, #211).** With `VET_MODE=production`, anything other than `VET_STORAGE=postgres`
(unset, blank, `sqlite` or an unknown value) stops startup before any SQLite file is opened or created, with
`VET_STORAGE must be postgres in production: ... npm run migrate:sqlite-to-pg ...`. `postgres` with invalid settings
stops with the setting's own message. No URL or value is printed. The web server checks this in its startup guard,
together with the staff-identity settings. The MCP server and the CLIs that build their store from the same selection
(`restore`, `catalog`, `archive`, `eval:record`) refuse in the same way. For them a missing `VET_MODE` counts as
development; the image sets `VET_MODE=production`. `npm run migrate:sqlite-to-pg` and `npm run db:migrate` do not use
the selection and keep working in production mode.

- **Migrations** never run inside the app. `npm run db:migrate` (`scripts/db-migrate.js`) applies them as the
  schema owner, under an advisory lock, and is idempotent. In Compose it is the one-shot `migrate` service.
  The app connects as `vetscribe_app` and refuses to serve (`STORAGE_UNAVAILABLE`, 503) until the recorded
  migrations match its own.
- **Readiness.** `/readyz` and `/health` add `database: { status, migrationVersion }`, from `postgresHealth`. They
  return 503 when the database is unreachable or unmigrated, with no host, user or error text. `/livez` never touches
  the database. SQLite responses are unchanged.
- **Archive reader role (#142).** `migratePostgres` also grants the operator-created `vetscribe_archive_reader` role
  `SELECT` on the archive-reader allowlist only, revoking everything else on each run
  (`lib/storage/archiveReaderGrants.js`). The archive CLI reads the retained tables with that role
  (`VET_ARCHIVE_READER_DATABASE_URL`, `lib/archive/archiveReader.js`). Setup and diagnostics:
  [production-runbook.md](production-runbook.md#archive-reader-role-on-postgresql-142).
- **Shutdown** closes the store after in-flight requests and the final snapshot, which drains the pool.
- Backups, snapshots and the restore CLI still act on the SQLite-era files; PostgreSQL snapshots are #140.

## Table registry and SQLite-to-PostgreSQL migration (DB-08, #141)

`lib/storage/tables.js` is the registry of every authority table (round 9, K2). Each entry records the table's primary
key, its copy order, whether it is append-only, its hash-chain verifier (`audit_events`, `agent_messages`,
`controlled_substance_log`) and how its SQLite row maps to the PostgreSQL row. A unit test fails if the registry and
the SQLite schema list different tables. **A new authority table must be added to the registry, with copy and verify
tests, in the same change that adds it to the adapters.**

`npm run migrate:sqlite-to-pg -- --from <vetscribe.sqlite> [--to <DATABASE_URL>] [--dry-run]` uses the registry
(the cutover procedure is in [production-runbook.md](production-runbook.md)):

- **Source:** opened read-only, inside one read transaction, after `PRAGMA quick_check`. A table missing from the
  registry stops the run (`SOURCE_UNKNOWN_TABLE`). A read-only open of a WAL database can leave an empty `-wal` file
  and a `-shm` index next to it. The database content is never changed.
- **Copy:** in registry order and key order. Ids, sequences, positions, timestamps, revision history and hash values
  are written exactly, and PostgreSQL's `chain_heads` follow the last copied row. `*_schema_version` meta keys are not
  copied. The target's own values must be at least the source's (`TARGET_SCHEMA_OLDER`). The clinic binding is
  written first.
- **Resumable and idempotent:** each batch commits with its progress in target meta key `sqlite_migration`. A re-run
  verifies the copied rows (count and checksum up to the recorded key) before continuing. After a completed migration
  it only verifies. A target the tool did not start must be empty, apart from its schema seeds and the same clinic
  binding.
- **Verification:** per-table row counts and SHA-256 over canonical rows (PostgreSQL column names, JSON parsed,
  integers as numbers), compared between source and target. The target's chains are walked in full: audit
  sequences are contiguous from 1 and each event body matches its columns, and every agent-message and
  controlled-substance hash is recomputed. `chain_heads` must equal the last hashes, `clinic_id` must be equal, and
  `--archive-config` adds an archive `verify`. Any mismatch fails the run with a report that names the table and the
  check, and no values.
- **Text keys** are ordered byte-wise on both sides (SQLite `BINARY`, PostgreSQL `COLLATE "C"`), so keyset paging and
  checksums agree whatever the database collation.

## Known limits (cycle 1)

- `node:sqlite` is synchronous. While another process holds the write lock, a writer waits up to the 5 s busy
  timeout on the event loop before failing with `STORAGE_BUSY` (503, retryable). Locks are normally held for
  milliseconds.
- There is still one app replica per volume. Several processes (web server, MCP server, CLI) may share a volume
  safely, but the volume is local storage, not an independent immutable audit store. No retention claim is made.
- The legacy `changes.jsonl` imported at migration keeps its original (possibly unattributed) entries, labeled
  `legacy`.
