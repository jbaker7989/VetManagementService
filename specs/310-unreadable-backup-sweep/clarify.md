# Clarifications

- The coordinator confirmed in Orca message `msg_e7ad2a6a005a` that the sweep is advisory on `EACCES`, `EPERM`, or `ENOENT`. The incomplete scan reports `{ checked: false, reason: "unreadable" }`. A missing directory therefore produces the same notice and can still be created for retention.
- AC2's dry run returns `would_import`, and its import case returns `already_imported` on a rerun of the same source. Both include the advisory and exit 0.
- A fresh import requires permission to open and fsync the backup directory. On mode 0300, a controlled probe that bypassed the sweep still failed at retention's directory open. The coordinator approved a closed `BACKUP_DIR_UNUSABLE` refusal, exit 2, before any staging directory or legacy data commit. This preserves the #295 and #328 durability guarantees.
- Finish checking entries before removing candidates so an incomplete sweep leaves all candidates for a later run. Complete scans keep the existing age, entry type, reporting counts, and removal rules.
- Real mode-bit tests skip on root or Windows. The injected scan-error tests and the absent-directory test still run.
