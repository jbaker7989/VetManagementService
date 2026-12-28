# Spec for #293: legacy import leaves stale staging directories unreported

**Issue:** [#293](https://github.com/jbaker7989/VetManagementService/issues/293) (P2, 1 point). Found in round 21 validation, finding V5 (#250 follow-up).
**Base:** `r24/plan` (`1c6fd50`). **Branch:** `r24/293-stale-staging-dirs`.

## Problem

#250's staged retention writes the verified copies into a hidden `.legacy-import-staging-<stamp>-<n>` directory under `<data dir>/backups/` and renames it to `legacy-import-<stamp>-<n>` only once it is complete. A `migrate:legacy-json` run killed mid-copy runs no cleanup, so the hidden directory stays. Later runs leave it too, and nothing reports it. It is never discovered or reused (the leading dot keeps it out of `RETAINED_DIR`), but it holds copies of the clinic's legacy source files until an operator happens to find it.

## Acceptance criteria (verbatim)

- **AC1:** `migrate:legacy-json` reports any `.legacy-import-staging-*` directory older than a set age, giving a count and no paths, or removes it when no import holds the authority's write lock.
- **AC2:** an integration test with an orphan staging directory.

## Requirements

- **R1 (AC1, age):** a staging directory is stale when it is a real directory (not a symlink) directly in the backup directory, its name starts with `.legacy-import-staging-`, and its modification time is at least `STALE_STAGING_AGE_MS` (1 hour) old. Younger directories, files, symlinks and other names are never counted or touched.
- **R2 (AC1, report):** every run, including `--dry-run`, counts stale staging directories. When there is at least one, the text output adds one closed line with the count, the age and whether they were removed; `--json` adds `staleStaging: { found, removed, minAgeMs }`. No path, directory name, stamp or source value is printed.
- **R3 (AC1, remove only under the lock):** a non-dry run takes the authority's exclusive import lock (`acquireLock("legacy-json-import")`: a fenced lease on SQLite, an advisory lock on PostgreSQL) after the readiness check and holds it through retention and commit. Only while it holds that lock, and before this attempt creates its own staging directory, does it remove stale staging directories.
- **R4 (AC1, concurrency):** when another import holds the lock, the run waits for it (`IMPORT_LOCK_WAIT_MS`, 6 s: just past the 5 s SQLite lease, so a rerun straight after a killed import proceeds) and then imports or reports `already_imported`, as before. Only if the lock is still held after the wait does it refuse with `refused (IMPORT_IN_PROGRESS)`, exit 2, writing, retaining and removing nothing.
- **R5:** a dry run never takes the lock and never removes anything (it only reports), so it still writes nothing.
- **R6 (AC2):** an integration test plants an old and a young orphan in a real temporary backup directory and checks that only the old one is reported or removed, and that nothing is removed while another holder has the lock.

## Out of scope

- Parser text in `LEGACY_INVALID` causes (#294).
- Removing younger staging directories: a pre-#293 importer or a direct `store.importLegacyJson` caller does not take the lock, so the age is the guard for them.
