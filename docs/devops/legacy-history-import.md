# Retained-history import and the audit coverage cutoff (#21)

This guide is for clinic administrators and the release owner. It explains how to bring pre-#15 history into the audit history, and how to read what it does and does not prove.

## What it does

Before #15, VetScribe kept record changes in `backups/changes.jsonl` and `backups/changes.1.jsonl`, and wrote activity lines to stdout. The #15 cutover started comprehensive, versioned audit capture. At cutover it also kept those change lines as protected "legacy revisions" in the datastore. They did not appear in audit history.

`node scripts/legacy-history-import.js` turns that retained history into searchable audit events. It records where each event came from and how far it can be trusted. It never copies clinical values, contact details, notes, documents, tool arguments, IPs, session IDs or credentials. An imported event holds only the action, the record ID, changed field NAMES, the outcome and the original time. The full before/after values stay in protected retention, where they already were.

## Commands

Run them on the clinic host. The CLI talks to the datastore directly and is never exposed over HTTP. There is no npm alias.

```
node scripts/legacy-history-import.js inventory --data-dir <dir> --clinic-id <clinic>
node scripts/legacy-history-import.js dry-run   --data-dir <dir> --clinic-id <clinic> [--change-log <file>]... [--activity-export <file>]...
node scripts/legacy-history-import.js apply     --data-dir <dir> --clinic-id <clinic> [same sources]
node scripts/legacy-history-import.js check-ids --data-dir <dir>
```

Add `--json` to get a machine-readable report. Exit codes are 0 (done), 2 (refused, or identifiers need repair) and 1 (usage or storage error).

`inventory`, `dry-run` and `apply` refuse with `AUTHORITY_ABSENT` (exit 2) on a volume that has no clinic authority yet. Run the one-time `npm run migrate:legacy-json` (the #15 cutover, #209) and start the clinic deployment once to bind the volume, then run this import. `check-ids` still works before cutover.

If the cutover command reports `IMPORT_IN_PROGRESS` (exit 2) after its six-second wait, retry the cutover before running the retained-history import. SQLite writer contention during readiness or while claiming the import lock can use the full wait.

1. Run `inventory` and check that every source you expect is listed. The tool always reads these:
   - the canonical legacy revisions
   - the retained cutover copies, `backups/legacy-import-*/changes*.jsonl`
   - the current `backups/changes*.jsonl`

   Pass older change logs with `--change-log`. Pass pre-#15 stdout activity logs, or NDJSON from `npm run restore -- export-events`, with `--activity-export`.
2. Run `dry-run`. It writes nothing. Check that `accepted + rejected + duplicate = total`, and read the rejection codes.
3. Run `apply`. Rows go in bounded transactions (`--batch-size`, default 500). Then one `storage.legacy_import` summary event records the run's counts, sources, gaps and uncertainty.
4. You can re-run `apply` at any time: after a crash, after a source grows, or with a copy of a source under another name. Rows already imported count as `previously_imported`, and no event is created twice.

## Reading the result in audit history

A signed-in clinic admin uses `/api/audit/history` or `/api/audit/export` (#19):

- Imported events have `provenance: "legacy_import"` and an `import` block. It holds `sourceKind`, `sourceRef` (the SHA-256 of the source), `rowRef`, `originalId`, `importedAt`, `identity` and `coverageCutoff`.
- `timestamp` is the ORIGINAL time. `import.importedAt` is when the import ran.
- Executor attribution has three cases:
  - `legacy_recorded`: the actor comes from history the #15 cutover verified by hash.
  - `unknown`: there was no identity. Identity is never guessed from an IP, session or channel.
  - `unknown` with `identity: unverified`: the source had an actor claim that the cutover could not verify. The claim was not copied.
- Search `action=storage.legacy_import` to see each run's summary:
  - `comprehensiveSince`: the cutover time. Versioned capture covers everything from then on.
  - `gaps`: before the earliest retained row, between source intervals, and from the last legacy row to the cutoff.
  - `uncertainty`: `reads_not_captured` (change logs recorded only mutations), `rotation_discarded_older_rows` (legacy rotation kept only two files), `rejected_rows_present`, `identity_unverified_rows` and `ambiguous_identical_rows`.

## Rejection codes

| Code | Meaning |
|---|---|
| `malformed_json` | A complete line that is not JSON. |
| `truncated_tail` | An unfinished last line. |
| `line_too_large` | A line over 256 KiB. It is never loaded. |
| `not_object` | The row is not a JSON object. |
| `missing_row_id` / `invalid_row_id` | The change row has no usable ID. |
| `unsupported_class` | Not a patient/visit change, or an unknown activity type. |
| `invalid_timestamp` / `after_cutoff` | The time is missing or invalid, or after comprehensive capture began. |
| `invalid_action` / `invalid_outcome` / `unsupported_tool` | The value is outside the closed vocabularies. |
| `unsupported_record_id` | The record ID cannot be named in audit history. |
| `clinic_mismatch` / `invalid_identity` | The actor belongs to another clinic, or is malformed. |
| `id_collision` / `event_id_collision` | The same original ID has a different payload. It is never merged. |
| `unverified_event_reference` / `foreign_versioned_event` | A versioned event that is not in this datastore. |

Duplicate codes are `in_run_duplicate`, `previously_imported` and `already_captured` (already versioned evidence).

## Refusals (nothing is written)

| Code | Fix |
|---|---|
| `CLINIC_UNBOUND` | Start the clinic deployment once so the volume binds, then retry. |
| `CLINIC_MISMATCH` | `--clinic-id` does not match the volume's clinic. |
| `SOURCE_TOO_LARGE` / `SOURCE_TOO_MANY_ROWS` | Split the source, or raise `--max-bytes` / `--max-rows` deliberately. |
| `SOURCE_CHANGED` | The source changed between inventory and apply. Stop writers to it and re-run. |

## Unsupported record identifiers (cycle 1 review R-3)

A patient or visit ID that audit history cannot name is refused. Such an ID contains characters other than letters, digits and `. _ : -`, or is longer than 128 characters. Before this change, `/readyz` reported 200 while every page containing that record returned 503. Now:

- **Before the one-time import:** `npm run migrate:legacy-json` refuses the source (`refused (SOURCE_INVALID)`, exit 2) and writes nothing (#209; startup never reads the files). `check-ids` lists the collection, count and positions, never the values. Fix the ID in the legacy JSON file, and any visit `patientId` that points at it, keeping a copy of the original, then run the import again.
- **After cutover:** if the datastore already holds such an ID, readiness stays 503. Changing a clinical identifier needs an approved, lossless identifier mapping. This software does not apply one, and none has been approved. Escalate to the clinic administrator and the release owner. Do not edit the database by hand.

A malformed legacy change log still blocks the one-time import (#15, #209). To get past it, move the file aside, run `npm run migrate:legacy-json`, then pass the file with `--change-log`. Its bad rows are then counted and reported as coverage gaps.

## Limits of what this proves

- Imported rows are only as complete as what was retained. Gaps are reported, not filled.
- Activity logs never carry verified identity.
- An `/api/audit/export` JSON document is one object, so supply NDJSON (`export-events`) instead.
- Each run loads every existing event ID into memory to detect already-captured rows. This is bounded by the clinic's event count.
- Accepted candidates are held in memory as compact events (field names only, no values) until apply. The memory needed is bounded by `--max-rows` per source and by the 64-source cap.
- Blank lines are not rows and are not counted. Every non-blank line is counted.
- Rollback: the ledger table `legacy_import_rows` and the imported events are additive. Older application versions ignore them. Imported events are append-only and are never deleted to "undo" an import.
