# Plan for #293

## Changes

- `lib/storage/legacyImport.js` (staging and retention helpers only; #294 owns the parsers and `legacyInvalid`):
  - `STAGING_PREFIX`, `STALE_STAGING_AGE_MS` (1 hour);
  - `isStaleStaging(stat, name, { now, minAgeMs })`: the age filter;
  - `sweepStaleStaging(backupDir, { remove, now, minAgeMs })`, which returns `{ found, removed, minAgeMs }`;
  - `staleStagingReport(summary)`: the closed text line, or `null` when nothing was found.
  - `retainLegacySources` uses `STAGING_PREFIX`. Its behaviour is unchanged.
- `scripts/migrate-legacy-json.js`:
  - a non-dry run takes `store.authority.acquireLock("legacy-json-import", { ttlMs: 5000 })` after `checkReady`, polling for up to `IMPORT_LOCK_WAIT_MS` (6 s; the `lockWaitMs` option is the test seam), or refuses with `IMPORT_IN_PROGRESS`;
  - it sweeps with `remove: true` and imports, then releases the lock in `finally`;
  - a dry run sweeps with `remove: false`;
  - the result (or the error) carries `staleStaging` when `found > 0`, and the CLI prints `staleStagingReport` as an extra line.
- `lib/legacyJsonImport.js`: adds the `IMPORT_IN_PROGRESS` refusal message (one line, outside the planned area).
- `docs/devops/storage-authority.md`: the new decision row and a note on stale staging directories.

## Tests

| Level | File | What it checks |
| --- | --- | --- |
| Unit | `test/legacy-stale-staging-293-unit.test.js` | the age filter (old, young, at the boundary, a symlink, a file, other names); `sweepStaleStaging` with `remove` false and true on a temporary directory; the report message gives a count and age with no path |
| Integration | `test/legacy-stale-staging-293-integration.test.js` | `migrateLegacyJson` against real SQLite with an old and a young orphan: removes only the old one; a dry run only reports; a held import lock is waited for and then refused with `IMPORT_IN_PROGRESS`, leaving both (SQLite and PostgreSQL); a waiter proceeds once the holder releases; the SIGKILL-then-rerun sequence (`killDuringRetention.mjs`) cleans the aged orphan |
| E2E | `test/legacy-stale-staging-293-e2e.test.js` | `node scripts/migrate-legacy-json.js` on synthetic fixtures with a planted orphan: text and `--json` output give the count with no path, the orphan is removed, and the import succeeds |
