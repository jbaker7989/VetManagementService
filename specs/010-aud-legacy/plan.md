# Plan #21

Inputs read before planning: AGENTS.md, .specify/memory/constitution.md, cycle-3-audit-development-plan.md, cycle-1-claude-review.md (R-3), the cycle 2 tree at be1e3b3 (lib/store.js leases/fences, lib/storage/*, lib/auditEvents.js, lib/auditHistory.js).

## Pinned interfaces (before code)

`lib/legacyClassification.js` (NEW, pure, no I/O)
- `LEGACY_SOURCE_KINDS = ["canonical_revision", "retained_change_log", "change_log", "activity_export"]`
- `classifyChangeRow(entry, ctx)` / `classifyActivityRow(entry, ctx)` -> `{ status: "candidate", rowKey, payloadHash, event } | { status: "rejected", code } | { status: "already_captured" }`. `ctx = { clinicId, cutoff, identityEvidence, sourceKind, sourceRef, rowRef, batchId, importedAt, knownEventIds }`.
- `importEventId(rowKey)`, `payloadHash(entry)`, `computeCoverage({ sources, cutoff })`, `reconcile(counts)`.

`lib/storage/legacyImport.js` (existing; adds retained-history discovery only)
- `discoverRetainedHistorySources(backupDir)` -> ordered `{ kind, label, file }`.
- `readHistoryRows(file, { maxBytes, maxRows, maxLineBytes })` async iterator of `{ line, text | code }` with running SHA-256; truncated tail and over-long lines become coded rows.
- `readLegacyStorage` keeps failing closed for malformed clinical collections and change logs (unchanged behaviour).

`lib/auditEvents.js` (closed migration provenance vocabulary)
- `LEGACY_REJECTION_CODES`, `LEGACY_DUPLICATE_CODES`, `LEGACY_IDENTITY`, `LEGACY_UNCERTAINTY`, `validateImportProvenance(p)`, `buildImportedAuditEvent(fields)`; COUNT_KEYS add `acceptedCount`, `duplicateCount`, `sourceCount`. `validateAuditInput` unchanged (already refuses server fields, including `provenance`).

`lib/store.js` (ONLY the import transaction and metadata access)
- `importLegacyAuditBatch({ runId, batchId, rows: [{ rowKey, payloadHash, event }], summary? })` -> `{ accepted, duplicates: [{rowKey, code}], rejected: [{rowKey, code}], summaryEvent? }` in ONE `authority.write`. Each event is rebuilt by `buildImportedAuditEvent` and must equal its input; its clinic must equal the bound clinic; ledger and event insert together.
- `readLegacyHistoryState()` -> `{ clinicId, cutoff, cutoverSources, legacyRevisions, importedRowCount }` (read transaction).
- No change to mutate/appendAuditEvent/leaseTransaction/fences or the #24 `assignOpenVisit` section.

`lib/storage/sqliteAuthority.js` (ONLY additive schema/metadata ops)
- Tables `legacy_import_rows(row_key PK, payload_hash, event_id, batch_id, source_ref, imported_at)`, meta `legacy_import_schema_version=1`.
- tx ops `getImportRow(rowKey)`, `putImportRow(row)`, `importRowCount()`.

`lib/storedRecords.js` — record `id` must be an audit-referenceable token (value-free error).

`lib/auditHistory.js` — `projectEvent` adds `provenance: "legacy_import"`, `import` block and `legacy_recorded` attribution for imported events; CSV adds trailing `import` column.

`scripts/legacy-history-import.js` (NEW CLI) — `inventory | dry-run | apply | check-ids` with `--data-dir --clinic-id --change-log* --activity-export* --batch-size --max-bytes --max-rows --json`. Exit 0 success, 2 refused (caps/source changed/clinic mismatch), 1 usage/unavailable.

`lib/legacyHistoryImport.js` (NEW orchestration) — `runLegacyHistoryImport({ store, dataDir, clinicId, mode, changeLogs, activityExports, limits, onBatchCommitted })`.

## Approach
1. Spec/clarify/checklist/analysis (this folder) committed before tests.
2. RED: three new test files (unit, real integration, CLI+HTTP E2E) plus updated R-3 expectations; capture evidence/red.log.
3. Implement in order: vocabulary -> classification -> storage schema/tx -> store method -> orchestration -> CLI -> projection -> R-3 guard.
4. GREEN focused, then full `node --test test/*.test.js`; record counts in converge.md.

## Migration and rollback
Schema is additive (`CREATE TABLE IF NOT EXISTS`, new meta key). Rolling back the application leaves the table and imported events in place; older code ignores both (imported events are ordinary versioned events with an extra ignored `provenance` field; the projection of older code shows them as `versioned`). Audit events stay append-only (existing triggers). Never delete imported events to "undo" an import; re-runs are idempotent instead. Stop the service before apply is recommended but not required: the import is one BEGIN IMMEDIATE transaction per batch and coexists with live writers.

## Operational ownership
Clinic administrator runs dry-run then apply; the release owner checks the summary reconciliation and gaps through the authenticated history. Unknown named owners remain a release item for #13, not for this story.
