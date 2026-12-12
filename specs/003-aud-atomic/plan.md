# Implementation plan #15

Read constitution and shared contract before implementation. Ownership: lib/store.js, lib/backups.js, lib/jsonFile.js, new lib/auditEvents.js and lib/storage/*, scripts/restore.js, storage tests, storage docs. Dependency: #14 landed; #23 (validateStoredCollection duplicates) is consumed by migration and readiness.

## Architecture (as implemented)
- `lib/storage/authorityPort.js`: port (`ready/read/write/probeWrite/close` + transaction ops) used by `createStore`; `createStore({ authority })` accepts another adapter (managed SQL later).
- `lib/storage/sqliteAuthority.js`: Node 24 `node:sqlite` file `vetscribe.sqlite`; WAL, `synchronous=FULL`, `busy_timeout=5000`, `BEGIN IMMEDIATE` writes, in-process queue, append-only `audit_events` (UPDATE/DELETE triggers abort), tables `records`, `revisions` (protected before/after), `requests` (idempotency), `meta` (schema, clinic, migration provenance, projection cursor). Lazy open retried on every call; cutover marker `.storage-authority` prevents re-import if the DB disappears.
- `lib/storage/legacyImport.js`: strict legacy read; `validateStoredCollection` + duplicate check + change-log validation BEFORE any file is created; sources copied to `backups/legacy-import-*`.
- `lib/auditEvents.js`: envelope construction, actor normalization (explicit unknown), recursive metadata allowlist (names/counts/closed enums/route pattern, containers `page`/`upload`), bounded scope (100), clinic resolution, stable fingerprints.
- `lib/store.js`: domain API unchanged (`listPatients/listVisits/findPatient/upsertPatient/upsertVisit/checkReady/bindClinic/snapshot`) plus `mutatePatient/mutateVisit` → `{record,event,replayed}`, `appendAuditEvent`, `listAuditEvents`, `getAuditHealth`, recovery (`restoreState`, `revertChange`, `listChanges`, `readState`), `close`. One transaction per mutation: record + event + protected revision + request row. JSON files and `changes.jsonl` are projections written after commit under the write lock and repaired at every open.
- `lib/backups.js`: snapshot files from the authority (serialized; include clinicId); restore/revert delegate to store recovery transactions after a safety snapshot.
- `scripts/restore.js`: list-snapshots, list-changes (with event id), restore, revert, export-events (NDJSON, paged), verify.

## Rollback
Stop service, retain DB/WAL/marker/backups, export events and records, document audit coverage gap; never point an old binary at JSON silently (docs/devops/storage-authority.md).
