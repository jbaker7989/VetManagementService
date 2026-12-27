# Plan: DEP-04, one-time legacy JSON import (#209)

## Cause
`createStore` passes `createSqliteAuthority` a `loadLegacy` that reads the marker and the collection/change files, and
`migrate` imports them when a database has no completed import. `getClinicBinding()` reads `<dir>/.clinic-id` on every
call (`checkReady`, `bindClinic`, `boundClinic` outside a transaction). Both web and MCP initialisation reach these.

## Design

### Store startup (`lib/store.js`, startup/import section only; #196 owns prescription operations)
- `loadLegacy` returns an empty legacy set without touching the filesystem. `migrate(t, legacy)` is unchanged, so a
  new database still records the zero-count `storage.migrate` and an empty ledger (clarification 1).
- `readClinicMarker` is removed from the store. `getClinicBinding()` reads meta only; `bindClinic` no longer
  "migrates" a marker first.
- New `store.importLegacyJson(source, { clinicId, dryRun, now })`:
  1. `authority.write(t => ...)`: reads `listRecords` counts, `maxRevisionSeq`, meta `clinic_id` and
     `migration_provenance`, then `decideLegacyImport(...)`. Refusal → throws `LegacyImportRefusal(code)` (rolls back).
     `already_imported` and dry runs return the decision without writing.
  2. For `import`: retained copy (`retainLegacySources`) is made before the transaction; the transaction re-decides
     (FR-6), binds the clinic if unbound, then runs the existing `migrate(t, legacy)` body (factored as
     `importInto(t, legacy, retained)`), and the projection pointer moves to the newest revision.
  3. On a transaction failure the retained directory created by this run is removed (FR-7).

### Pure decision (`lib/legacyJsonImport.js`, new)
`decideLegacyImport({ source, target, configuredClinicId })` → `{ action: "import" | "already_imported" | "refuse", code }`.
`source = { files: [{name, sha256, size}], clinicId }`, `target = { patientCount, visitCount, revisionCount,
provenance, boundClinicId }`. Also `LegacyImportRefusal`, `REFUSAL_CODES`, `legacyImportOutcome` (value-free report).

### Source reader (`lib/storage/legacyImport.js`)
`readLegacySource(sourceDir)`: `readLegacyStorage` on the fixed legacy names plus a strict `.clinic-id` read (regular
file, not a symlink, clinic pattern) → `{ patients, visits, changes, files, clinicId }`. Invalid input throws
`LEGACY_INVALID` / `CLINIC_BINDING_INVALID` with generic messages.

### CLI (`scripts/migrate-legacy-json.js`, `npm run migrate:legacy-json`)
`--source <dir>` (required), `--data-dir <dir>` (default `VET_DATA_DIR` or `agent-home/memory`), `--clinic-id <id>`
(default `VET_CLINIC_ID`), `--dry-run`, `--json`. Backend from the same settings as the server (`readStorageConfig`,
`selectAuthority`, `operatingMode`; production needs explicit `VET_STORAGE`). Opens the store, `checkReady()`, runs the
import, closes. Exit 0/2/1 (FR-8). Output: one line `legacy-json import: <outcome> ...counts` or a JSON object.

### Docs and fixtures
`test/fixtures/legacy-json/` (synthetic `patients.json`, `visits.json`, `backups/changes.jsonl`, `.clinic-id`).
`test/helpers/legacyJson.js`: `importLegacyFixture(dataDir, files)` for tests that seeded by bootstrap.

## Test plan (constitution III)
| Level | File | Covers |
|---|---|---|
| Unit | `test/legacy-json-import-unit.test.js` | `decideLegacyImport` matrix (empty/nonempty target, same/different prior ledger, no source, clinic agreement and mismatch), `readLegacySource` validation (bad JSON, row, duplicate, change log, marker symlink/malformed), report is value-free (AC1) |
| Integration | `test/legacy-json-import-integration.test.js` | Real SQLite authority + synthetic source dir: persisted records, retained copy once, ledger and one `storage.migrate`, rerun `already_imported`, different source / nonempty / clinic mismatch refused with nothing written, commit failure removes the retained copy and a retry succeeds, startup ignores files and marker (AC1); PostgreSQL variant when `VET_PG_TEST_URL` is set |
| End-to-end | `test/legacy-json-import-e2e.test.js` | Real `server.js` against an existing authority with legacy fixtures (and a marker) present: records unchanged, files untouched; MCP stdio startup likewise; then `npm run migrate:legacy-json` on a fresh volume, restart server, records over HTTP; exit codes and safe output (AC1, AC2); tracked-file and fixture checks (AC2) |

## Risks
- Many existing tests seed by writing JSON before the store opens. They move to `importLegacyFixture` (explicit import
  setup) or to empty starts; no assertion is weakened.
- Existing deployments: every volume opened since #15 already has a database, so startup behaviour for them is unchanged.
  A pre-#15 volume must run the CLI (documented).
