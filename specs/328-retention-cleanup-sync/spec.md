# Legacy JSON retention cleanup durability

GitHub issue [#328](https://github.com/jbaker7989/VetManagementService/issues/328).

After a failed post-rename sync, retention removes the attempt's published directory without flushing the parent. A host crash can restore that directory entry, which retained-history discovery can see and the stale-staging sweep cannot remove. The CLI also omits the cleanup diagnostic. The transaction rollback and duplicate-import paths similarly discard cleanup failures.

## Acceptance criteria

- **AC1.** Sync the backup directory after removing a published retention directory. Record a failed cleanup sync without a path.
- **AC2.** When a cleanup failure is recorded, report one fixed operator diagnostic, `a retained copy may remain; see the runbook`. Exit nonzero and report the failed attempt. Keep a single JSON object with the diagnostic in JSON mode.
- **AC3.** Cover AC1 and AC2 at unit and end-to-end level, with integration coverage through a real SQLite authority and temporary backup directory.

Preserve the primary import error when cleanup also fails. Remove only the copy owned by the current attempt, preserving copies named by committed provenance or protected by an ambiguous commit. Keep stale-staging detection and retries compatible with #293.
