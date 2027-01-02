# #310 Convergence

| AC | Unit | Integration | End to end |
| --- | --- | --- | --- |
| AC1 | `unreadable-backup-sweep-310-unit.test.js` checks `EACCES`, `EPERM`, and `ENOENT` from both scan calls, preserved `EIO`, and no removal after an incomplete scan | `unreadable-backup-sweep-310-integration.test.js` checks the closed notice on a mode-0300 dry run and rerun, plus the metadata on a fresh refusal | `unreadable-backup-sweep-310-e2e.test.js` checks exact text and JSON, including the notice when the directory is absent |
| AC2 | The scan unit tests exercise the error classification that permits the import to continue | Mode 0300 yields `would_import` without a database, `already_imported` without any state change, and a fresh `BACKUP_DIR_UNUSABLE` refusal without records, revisions, provenance, or retained directories. Restoring permissions permits a successful import | npm returns exit 0 for the dry run and rerun, and exit 2 for the fresh refusal with a closed diagnostic and empty backup directory |

The [base reproduction](evidence/repro.log) shows the scan failure and verifies the later retention-directory open failure independently. The [coordinator decision](clarify.md) accepts the successful rerun and deliberate fresh refusal for AC2.

[Red](evidence/red.log) records 13 failures and 2 passing controls. [Green](evidence/green.log) records all 15 cases passing. The [combined gate](evidence/gates.log) records 221 passes and 3 PostgreSQL skips. The dependency audit and diff checks passed. Neither behaviour digest's file list overlaps the branch diff.

`lib/legacyJsonImport.js` adds the closed refusal vocabulary. `docs/devops/storage-authority.md` documents it and the advisory. The #293 unit and #295, #309, and #328 CLI assertions now account for an absent directory's diagnostic while retaining their exact-output and cleanup checks.
