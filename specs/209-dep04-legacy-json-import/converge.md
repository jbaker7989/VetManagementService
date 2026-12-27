# Converge: DEP-04, one-time legacy JSON import (#209)

## AC → evidence

| AC | Status | Tests |
|---|---|---|
| AC1 startup no longer reads `patients.json`, `visits.json` or `.clinic-id` | Met. `createStore` hands the SQLite authority a `loadLegacy` that returns an empty set without touching the filesystem; a new database records the same zero-count `storage.migrate` an empty volume always did. `getClinicBinding`/`bindClinic` read database meta only; the store no longer has a marker reader. Web (`lib/agentSession.js`) and MCP (`agent-home/mcp/server.js`) are unchanged and inherit this. Readiness gates (record validation, quick check, write probe, directory checks, database clinic binding) are unchanged. | integration "reported defect" (store on a directory with fixtures and marker: empty, unbound, files byte-identical, no rename, no retained copy); e2e `node server.js` and stdio MCP on an existing authority with fixtures and a conflicting marker (ready, only database records, files untouched); `open-race`, `cycle1-review` (concurrent first opens see an empty clinic), `bug25`, `no-json-copies`, `storage-selection-integration`, `health` (legacy rows and markers no longer affect readiness) |
| AC1 `npm run migrate:legacy-json` performs the existing import once, with retained-source copies and audit | Met. `scripts/migrate-legacy-json.js` reads an explicit `--source` (`readLegacySource`: the strict #15 reader plus a strict marker read), uses the configured destination (`VET_STORAGE`/`DATABASE_URL`/`--data-dir`; production needs explicit `VET_STORAGE`), runs the server's readiness gates, then `store.importLegacyJson`. The import reuses the #15 cutover body (`importInto`): collections, `legacy` revisions, one `storage.migrate` event, `migration_cutoff` and the `migration_provenance` ledger, in one transaction. The decision (`lib/legacyJsonImport.js`) is re-made inside the write transaction. | unit decision matrix, reader validation, report; integration import/ledger/retained-once/rerun, refusals write nothing (6 codes), commit failure cleanup + retry, dry run, PostgreSQL destination; e2e CLI dry-run → import → two server restarts serving the records → rerun `already_imported` → mismatch exit 2; `cycle1-review` four concurrent CLI processes commit exactly once |
| AC1 detail: retries, partial failures, clinic mismatch, nonempty target, exit status, safe diagnostics, operator sequence | Met. Closed outcomes `imported`, `already_imported`, `would_import`, refusals `NO_SOURCE`, `CLINIC_MISMATCH`, `TARGET_NOT_EMPTY`, `ALREADY_IMPORTED_DIFFERENT`, `SOURCE_INVALID`, `SOURCE_MARKER_INVALID` (exit 2), usage/storage `failed (<code>)` (exit 1). Output never carries paths, values, clinic IDs or driver text. Operator sequence and decision table: `docs/devops/storage-authority.md`. | integration refusals and value-free messages; e2e output leak checks; `duplicate-identifiers` and `legacy-history-e2e` (exit 2, `SOURCE_INVALID`, no values) |
| AC1 provenance edge case (status msg_bcf80282a862) | Met. Retained copies are written from the validated, hashed bytes (non-enumerable `bytes` on each source entry) with `wx`, re-read and checked against size and SHA-256 before the commit. | unit "retained copies hold exactly the validated, hashed bytes" (red on baseline: hash mismatch); integration "a source edited during the import leaves ledger and retained copy consistent" |
| AC1 review follow-up (status msg_18388b66f10c) | Met. (1) After a write error the copy is removed only if the ledger does not name it; a committed (`afterCommit` failure) or unreadable outcome keeps it. (2) Each attempt creates `legacy-import-<time>-<9 random digits>` exclusively (still matching #21's discovery pattern) and removes only its own directory on a copy error. (3) `--dry-run` on an absent SQLite target decides against an empty target without creating a database; it skips the readiness write probe. Help and docs say what a dry run does on an existing database. | integration "a failure after COMMIT keeps the committed retained copy", "concurrent attempts in the same millisecond retain into separate directories", dry-run asserts an empty data directory and a dry-run mismatch refusal; red in `evidence/red-review.log` |
| AC2 `patients.json`/`visits.json` untracked; test example data under `test/fixtures` | Met. Already untracked and ignored by `6509bed` (before the base); not read on this branch. Synthetic inputs: `test/fixtures/legacy-json/`. Tests that relied on bootstrap seeding now seed explicitly (`test/helpers/legacyJson.js`, `createTempStore`, `lib/eval/seed.js`). | e2e AC2 (git ls-files empty, check-ignore, fixture listing, npm script); integration and e2e use the fixtures |
| AC2 detail: SKILL and CLI docs point to supported entry points | Met. README (commands, backups section), `storage-authority.md`, production runbook, `legacy-history-import.md`, `deprecations.md` row 4 (**Removed** in round 16), SKILL.md local development, `.gitignore` note, CLI `--help`, `legacy-history-import.js` repair text. | Review |

Three levels (constitution III): unit `test/legacy-json-import-unit.test.js` (6), integration
`test/legacy-json-import-integration.test.js` (9, one gated on PostgreSQL; 6 refusal subtests), end-to-end
`test/legacy-json-import-e2e.test.js` (4).

## Decisions and interpretations
- **D1 zero-count initialization event kept.** A database created by any start still records `storage.migrate` with
  zero counts and an empty ledger (unchanged from an empty legacy volume). An import into it adds the import's own
  event, so a SQLite volume that was started before its import holds two `storage.migrate` events; PostgreSQL and a
  CLI-first SQLite volume differ only in that the CLI's open creates the zero-count one. Tests that counted exactly
  one (`audit-history-e2e`, `audit-history-desc-integration`) now account for it.
- **D2 rerun identity.** Same source = the ledger's `patients.json`/`visits.json` names and hashes. The change log
  is excluded because the compatibility projection keeps appending to it in a live data directory.
- **D3 sources are read-only.** The import never renames `.clinic-id` (the old `.clinic-id.migrated` step is gone).
- **D4 export ignores the marker (#238 V-8 interaction).** `npm run export` used to refuse any `.clinic-id`,
  because the store would have consumed it. The store no longer reads it, and a refusal would block export forever
  after an import whose source was the data directory. Export now ignores the marker and verifies the database
  binding as before; it still never binds. The three V-8 tests were updated accordingly (a configured clinic on an
  unbound authority still refuses). Codex: please confirm this interpretation.
- **D5 eval harness.** `lib/eval/runner.js` and `lib/eval/rx.js` (live Rx) relied on bootstrap seeding of their
  disposable volumes. They now seed through `lib/eval/seed.js` (the same explicit import). Replay results are unchanged
  (eval-replay suite green); clinical and Rx replay CLIs still need Codex's validation run.
- **D6 duplicate and malformed legacy input** (#23, #127, #15-D, #21 R-3) moved from readiness to the import, where it
  is refused before any database exists. Malformed authority rows still fail readiness (unchanged tests).

## Evidence
- `evidence/red.log`: new tests on the base, 6/6 failing, plus the reproduction and provenance probe 2/2 failing.
- `evidence/red-review.log`: the three review tests, 3/15 failing before the follow-up fix.
- `evidence/mutation.log`: file-reading `loadLegacy` restored → the startup tests fail.
- `evidence/green.log`: suite results.

## Outstanding
- **`npm run test:archive`: 1 failure (15 pass, 1 skip).** "archive-cli: a clinic migrated before binding ..." expects
  one unbound event and gets two, most likely the D1 zero-count initialization event plus the import's event. Fix
  either the fixture assertion or D1 (create the SQLite database with the import as its opening migration). Not done.
- Docker: only SEC-002 and #137 ran (2/2 pass); the full Docker suite did not run. Browser 63/63 passed.
- Not run: clinical and Rx eval replay CLIs, Node 24 CI.
