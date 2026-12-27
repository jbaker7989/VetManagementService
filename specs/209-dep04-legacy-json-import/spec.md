# Spec: DEP-04, legacy JSON storage becomes a one-time import command (#209)

**Issue:** [#209](https://github.com/jbaker7989/VetManagementService/issues/209) · **Type:** Deterministic · **Priority:** P1 ·
**Points:** 3 · **Feature:** #175 DEP-001 · **Depends on:** #141 (closed) · **Round:** 16 · **Base:** `397714a9`

## Story
As an operator, I want the server to read only the database at startup, so that no replica depends on files in its
working directory.

## Background
Since #15 the default SQLite authority imports `patients.json`, `visits.json` and `backups/changes{.1,}.jsonl` the first
time it opens a data directory with no database, and `getClinicBinding()` copies a legacy `.clinic-id` marker into
database meta (then renames it) on every readiness check and clinic bind. Web (`lib/agentSession.js`) and MCP
(`agent-home/mcp/server.js`) both build their store with these file paths, so both startups read the files. A second
replica that starts on a fresh volume could import (or silently start empty from) whatever files happen to be in its
working directory. Deprecation row 4 (`deprecations.md`) names the replacement: a one-time
`npm run migrate:legacy-json` and the clinic binding in database meta.

Commit `6509bed` (before this round's base) already stopped tracking `agent-home/memory/patients.json` and
`visits.json` and git-ignores them. This branch confirms that and does not read them.

## Live acceptance criteria (GitHub, verbatim)
- **AC1.** Startup no longer reads `patients.json`, `visits.json` or the `.clinic-id` marker; `npm run migrate:legacy-json`
  performs the existing import once, with its retained-source copies and audit.
- **AC2.** `agent-home/memory/patients.json` and `visits.json` are no longer tracked in the repository; the example data
  needed by tests lives under `test/fixtures`.

## Round 16 plan detail (carried into requirements)
- **AC1 detail.** Remove patient, visit and marker reads from web and MCP initialization. Preserve database clinic
  binding and the other readiness gates. Move legacy file discovery and its validations to
  `npm run migrate:legacy-json` using explicit sources and the configured destination. Reuse the import ledger,
  retained copies and audit. Treat retries, partial failures, mismatched clinic identity and nonempty target data
  explicitly. Document exit status, safe diagnostics and the operator sequence before startup.
- **AC2 detail.** Remove tracked legacy patient and visit data in the worker branch, and move synthetic example inputs
  into `test/fixtures`. Update fixtures or explicit import setup that relied on bootstrap seeding. Confirm the SKILL and
  CLI documentation point to the supported entry points.

## Functional requirements
- **FR-1 (AC1).** Opening a store (web, MCP, operator CLIs other than the import) never opens, stats or reads
  `patients.json`, `visits.json`, `backups/changes{.1,}.jsonl` or `.clinic-id`. A data directory with no database starts
  as an empty clinic even when those files are present. The files are left untouched.
- **FR-2 (AC1).** Clinic binding comes only from database meta `clinic_id`. `bindClinic`, `getClinicBinding` and
  `checkReady` keep their existing behaviour for a database binding (write-once, mismatch refuses, readiness fails closed).
  The other readiness gates (record validation, quick check, write probe, directory permissions) are unchanged.
- **FR-3 (AC1).** `npm run migrate:legacy-json -- --source <dir>` reads a legacy data directory explicitly given by the
  operator: `patients.json`, `visits.json`, `backups/changes.1.jsonl`, `backups/changes.jsonl` and `.clinic-id`. The
  destination is the configured authority (`VET_STORAGE`, `DATABASE_URL`, `VET_DATA_DIR`/`--data-dir`), the same one the
  server opens. `--dry-run` validates and reports the decision without writing.
- **FR-4 (AC1).** All source input is validated before any write, with the existing strict reader: malformed JSON,
  malformed records, duplicate IDs, a malformed change log, or a malformed/non-regular `.clinic-id` refuse the whole run.
- **FR-5 (AC1).** The import commits in one transaction exactly as the #15 cutover did: collections, `legacy` revisions,
  one `storage.migrate` audit event (`patientCount`, `visitCount`, `changeCount`, `source: "migration"`), meta
  `migration_cutoff` and the ledger `migration_provenance` (source names, SHA-256, sizes, counts, retained folder,
  event ID). Source bytes are copied to `<data-dir>/backups/legacy-import-<time>/` before the commit.
- **FR-6 (AC1), rerun and target decisions.**
  - Same clinical source already imported (ledger's `patients.json`/`visits.json` names and hashes match): outcome
    `already_imported`, exit 0, nothing written, no second retained copy or event.
  - A different source already imported: refused `ALREADY_IMPORTED_DIFFERENT`.
  - Target has records or revisions and no ledger import: refused `TARGET_NOT_EMPTY`.
  - No `patients.json` and no `visits.json` in the source: refused `NO_SOURCE`.
  - Clinic identity: the source marker, the configured clinic (`--clinic-id` or `VET_CLINIC_ID`) and the database
    binding must agree wherever present, else refused `CLINIC_MISMATCH`. An unbound database is bound in the import
    transaction to the agreed identity.
  - The decision is re-made inside the write transaction, so a concurrent importer or app write cannot slip between
    check and commit.
- **FR-7 (AC1), partial failures.** If the commit fails after the retained copy was made, the copy made by this run is
  removed and the run exits 1 with nothing imported; a retry starts clean. Source files are never modified or renamed.
- **FR-8 (AC1), exit status and diagnostics.** Exit 0 imported or already imported; 2 refused (closed code); 1 usage
  or storage error. Output carries only the outcome, closed codes, counts and source hashes/sizes; never paths,
  record values, clinic identifiers, connection strings or error text from drivers.
- **FR-9 (AC2).** `agent-home/memory/patients.json` and `visits.json` stay untracked and git-ignored. Synthetic example
  input lives in `test/fixtures/legacy-json/`. Tests that relied on bootstrap seeding seed through the import instead.
- **FR-10 (AC1, AC2), docs.** README, `docs/devops/storage-authority.md`, the production runbook, `deprecations.md` row 4,
  `agent-home/mcp/SKILL.md` and the `.gitignore` note describe the operator sequence (import before first start, or
  into the empty database a start created) and the supported entry points.

## Clarifications (resolved)
1. *Does a fresh startup still record `storage.migrate`?* Yes, unchanged: a database created by startup records one
   zero-count `storage.migrate` with an empty source list, as an empty legacy volume always did. Its ledger has no
   sources, so it counts as "no prior import" and the CLI may import into it while it holds no records.
2. *Explicit source form?* One `--source <dir>` in the legacy layout. Per-file flags would let an operator combine
   collections from different volumes, which the ledger could not describe.
3. *Rerun identity?* Only the clinical collections' names and hashes. A change log in a source that is also the live
   data directory keeps growing after cutover (compatibility projection), so it cannot decide "same source".
4. *Where are retained copies?* In the destination's `backups/` (`--data-dir`), where #21's history import discovers
   them, also for PostgreSQL destinations.
5. *Should startup warn when legacy files are present?* No. Any check would keep a file dependency in startup; the
   operator sequence is documented, and an accidental first start is recoverable because the CLI imports into the
   empty database startup created.
6. *Production guard?* As `npm run export` (#238 D3): production requires an explicit `VET_STORAGE`.

## Out of scope
- The veterinarian roster file import (DEP-05, #210) and legacy snapshot files (DEP-07, #212).
- #21's retained-history CLI (`scripts/legacy-history-import.js`) beyond its repair text.
- Prescription records (#196) and other round 16 stories.
