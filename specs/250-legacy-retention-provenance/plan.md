# Plan for #250

## Change

`lib/storage/legacyImport.js` `retainLegacySources`:

1. Reserve an attempt suffix by creating `.legacy-import-staging-<stamp>-<n>` exclusively (mode 0700), retrying on `EEXIST` as before.
2. For each validated entry: write `entry.bytes` with `wx` and mode 0600, fsync, close, read back, and compare size and SHA-256 with the entry. A mismatch raises `LEGACY_RETAIN_MISMATCH`.
3. Fsync the staging directory, rename it to `legacy-import-<stamp>-<n>`, and fsync the backup directory (best effort where the platform can't fsync a directory).
4. On any error, remove the staging directory (best effort) and rethrow. The final name is never created on failure.

The return value is still the final directory path, so `store.importLegacyJson`, the ledger's `retained` name and #21 discovery are unchanged.

## Tests

- Unit (`test/legacy-retention-provenance-250-unit.test.js`): byte and hash equality for `[]` against `  []`; a read-back mismatch fails and leaves no directory; no `legacy-import-*` directory is visible while copies are still being written.
- Integration (`test/legacy-retention-provenance-250-integration.test.js`): a source replaced between the read and the retention; a failed retention (read-only backup directory) commits no records, binding or success audit event in SQLite (and PostgreSQL when `VET_PG_TEST_URL` is set) and the retry succeeds; a retention killed by SIGKILL leaves nothing discoverable and the retry's ledger matches its only retained directory.
- End to end (`test/legacy-retention-provenance-250-e2e.test.js`): `npm run migrate:legacy-json` killed during retention, then run again; the ledger hashes match the retained copies, #21 discovery finds only the ledger's directory, and a refused run's stderr carries no fixture values.

## Risk

Small, in one function. Rename of a fresh directory within one parent directory is atomic on the supported platforms.
