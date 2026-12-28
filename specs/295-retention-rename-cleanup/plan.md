# Plan for #295

## Change

`lib/storage/legacyImport.js`, `retainLegacySources` only:
- a `renamed` flag, set once `fs.rename(staging, directory)` resolves;
- the catch removes `renamed ? directory : staging` (recursive, force), then rethrows the original error;
- if that removal rejects, it records `{ phase: renamed ? "renamed" : "staging", code }` as `error.retentionCleanup` (only when the error is an object and the property can be set) and still rethrows the original error.

Nothing else changes: the staging name, the exclusive `mkdir`, the copy verification, the sync order, the sweep, the lock and the store's post-commit clean-up.

## Tests

- **Unit** `test/legacy-retention-rename-cleanup-295-unit.test.js`: EIO after the rename (AC2), a retry after it, EIO before the rename, a failing rename, and a failing clean-up after the rename.
- **Integration** `test/legacy-retention-rename-cleanup-295-integration.test.js`: `migrateLegacyJson` with SQLite and a real temporary backup directory, two failing attempts and a clean retry; and the staging-phase fault.
- **E2E** `test/legacy-retention-rename-cleanup-295-e2e.test.js`: `npm run migrate:legacy-json` with the seam preloaded, text and `--json`, then a clean rerun.
- **Seam** `test/helpers/failDirectorySync.mjs`.

## Risks

- The seam relies on `legacyImport.js` using `fs.promises.open` for directory syncs; each test asserts the fault fired, so a change of mechanism fails loudly instead of passing vacuously.
