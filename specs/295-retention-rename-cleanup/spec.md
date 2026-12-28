# Spec for #295: legacy retention leaves its renamed directory when the final directory sync fails

**Issue:** [#295](https://github.com/jbaker7989/VetManagementService/issues/295) (P2, 1 point). Found in round 21 validation, finding V7 (#250 follow-up).
**Base:** `r25/plan` (`38a166c`). **Branch:** `r25/295-retention-rename-cleanup`.

## Problem

`retainLegacySources` (`lib/storage/legacyImport.js`) writes and verifies the copies in a staging directory, syncs it, renames it to `legacy-import-<stamp>-<n>`, then syncs the backup directory. If that last sync fails (for example with EIO), the catch removes only `staging`, which no longer exists after the rename. A complete, verified but uncommitted `legacy-import-*` directory stays, and #21 history discovery reads it. Each retry adds another, and a later successful import keeps them all (`evidence/repro.log`).

## Acceptance criteria (verbatim)

- **AC1:** any failure after the rename removes the renamed directory before the error propagates.
- **AC2:** a unit test injects a failing directory sync and finds no `legacy-import-*` directory.

## Requirements

- **R1 (AC1):** retention tracks its phase. A failure before the rename completes removes the staging directory (unchanged, #250). A failure after it removes the renamed `legacy-import-*` directory. In both cases the original error is rethrown, the same object.
- **R2 (AC1):** a clean-up that fails does not replace or hide the original error. It is recorded on that error as `retentionCleanup: { phase, code }` (`phase` is `staging` or `renamed`; `code` is the clean-up error's code, or `UNKNOWN`), with no path or message.
- **R3 (AC1):** through `migrate:legacy-json`, such a failure commits nothing (no records, no success audit event, no ledger entry naming a directory), leaves nothing for history discovery, and a retry succeeds with exactly one retained directory.
- **R4 (AC2):** a unit test injects a failing directory sync after the rename and finds no `legacy-import-*` or staging directory.
- **R5:** #293's lock and stale-staging sweep and #250's staging and verification are unchanged.

## Out of scope

- Syncing the backup directory again after the clean-up (best effort only; a crash there is the #293 class of leftover, but for a non-hidden name, and is noted in `converge.md`).
- PostgreSQL-specific behaviour: retention runs before either authority's commit.
