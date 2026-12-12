# #21 Retained-history classification and repeatable migration (AUD-001 S7)

Issue: https://github.com/jbaker7989/VetManagementService/issues/21 (parent feature #13).
Normative plan: docs/product/02-planning-and-alignment/cycle-3-audit-development-plan.md ("Migration architecture and trusted import interface").
Classification authority: the parent approved MINIMAL legacy classification only — allowlisted metadata and provenance, original timestamps, explicit unknown for missing identity, no raw sensitive before/after values, reconciled accepted/rejected counts. No retention, hold or disposition policy is approved or implied.

## User story

As a clinic administrator, I want historical evidence imported with clear provenance so I know which records predate comprehensive audit coverage.

## Acceptance criteria (issue text, refined into testable requirements)

**21-A Inventory and repeatable import.**
- A1. The import CLI inventories every retained history source: canonical legacy revisions in the authority (kind `legacy`, written by the #15 cutover), retained cutover copies `backups/legacy-import-*/changes{,.1}.jsonl`, current `backups/changes.1.jsonl` and `backups/changes.jsonl`, and any operator-supplied change logs (`--change-log`) or legacy activity/audit exports (`--activity-export`). For each source it reports kind, a value-free label, SHA-256, byte size, row count and the first/last original timestamps. It never prints file contents.
- A2. Rows have a stable identity that does not depend on file name or position across files: change rows use their original change `id` (`change:<id>`); activity rows use the canonical content hash plus the occurrence index of that hash inside the source (`activity:<hash>:<n>`). The imported event ID is `legacy-` + the first 32 hex of SHA-256 of that identity.
- A3. A durable ledger (`legacy_import_rows`, SQLite, additive) records every accepted row key, payload hash, event ID, batch and source reference in the SAME transaction as its event. Re-running (re-apply, restart, crash retry, copying the same source under a new name, overlapping exports, appended sources) never creates a second event for a known row.
- A4. An original ID that reappears with a different payload is a collision: it is rejected (`id_collision`), never silently merged or overwritten. An imported event ID that already exists in `audit_events` without a matching ledger row is rejected (`event_id_collision`).
- A5. Import uses the trusted admin-only `store.importLegacyAuditBatch(input)` transaction. It is not reachable through `appendAuditEvent` or any HTTP route. Ordinary `appendAuditEvent` callers cannot set `timestamp`, `eventId`, `sequence`, `schemaVersion`, `protectedRevisionRef` or `provenance`.

**21-B Time, provenance, identity, cutoff and gaps.**
- B1. An imported event's `timestamp` is the ORIGINAL source time. `provenance.importedAt` records the import time separately. Rows with missing, unparseable or post-cutoff times are rejected with a code, never stamped with "now".
- B2. Every imported event carries a closed-vocabulary `provenance` block: `kind: legacy_import`, `batchId`, `importedAt`, `sourceKind`, `sourceRef` (SHA-256 of the source bytes), `rowRef`, optional `originalId`, `originSource`, `identity` and `coverageCutoff`.
- B3. Missing identity is `unknown`. Identity is never inferred from IP, session ID, source channel or file name. A recorded actor is kept (`identity: recorded`) only when the row comes from evidence the cutover verified: canonical legacy revisions, or a retained source whose SHA-256 matches the cutover provenance. Any other recorded actor (`identity: unverified`) is replaced by the explicit unknown actor; the claim is counted, not copied.
- B4. The coverage cutoff is the #15 cutover time (`migration_cutoff`), when comprehensive versioned capture began. Each apply run writes a `storage.legacy_import` summary event whose provenance lists the source intervals, the gaps (before the first retained row, between source intervals, and between the last legacy row and the cutoff) and closed uncertainty codes (`reads_not_captured`, `rotation_discarded_older_rows`, `rejected_rows_present`, `identity_unverified_rows`, `ambiguous_identical_rows`).
- B5. The authenticated history and export routes (#19) project imported events as `provenance: "legacy_import"` with an `import` block, and attribute recorded legacy actors as `legacy_recorded` (not live-verified). The summary event projects its cutoff, gaps and uncertainty. CSV export carries the same block in an `import` column.

**21-C Reconciliation and sensitive-data exclusion.**
- C1. For each run, `accepted + rejected + duplicate = total source rows`, per source and in total. Duplicates are sub-classified (`in_run_duplicate`, `previously_imported`, `already_captured`). Rejections use a closed code vocabulary. Dry-run, apply, re-apply and post-crash restart all reconcile.
- C2. Imported events carry only allowlisted metadata: changed field NAMES, counts and closed codes. Raw before/after values, contact details, notes, documents, tool arguments, IPs, session IDs and credentials never enter imported events, summary events, CLI output or rejection reports. Rejection reports identify rows by source hash reference and line number only.
- C3. Bounds: per-source bytes (default 64 MiB), per-source rows (default 250000), per-line bytes (256 KiB; longer lines are rejected as `line_too_large`), batch size (default 500, max 5000). Over-cap sources refuse the whole run before any write, with a value-free message. Malformed and truncated rows are counted and classified with coverage uncertainty, never treated as empty.
- C4. A source that changes between inventory and apply refuses the run (`SOURCE_CHANGED`) before any write.

**R-3 (cycle 1 review residual) — unsupported audit-reference IDs.**
- R1. A patient or visit whose `id` cannot be named in an audit target/scope (not a token `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`) is invalid stored state. Cutover refuses it (no authority is created, every data route 503s) and readiness (`/readyz`) reports 503 for an existing authority that contains one. Liveness stays 200.
- R2. Errors are value-free and actionable ("identifier is not audit-referenceable"). `legacy-history-import check-ids` reports per collection the count and positions of such records, never the values. No identifier is rewritten and no mapping is applied: a lossless mapping requires explicit approval that does not exist.
- R3. Malformed clinical collections still fail closed exactly as before (#15/#23).

## Out of scope
Retention, hold and disposition (#18 policy). Archive transport. Approved identifier remapping. Importing post-cutover live activity logs (rejected as `after_cutoff`: comprehensive capture already covers that time). Package script aliases (#18 owns package files; the CLI is invoked as `node scripts/legacy-history-import.js`).
