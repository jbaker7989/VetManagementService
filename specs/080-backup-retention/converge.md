# Convergence: #80

Branch: `jbaker7989/r5-80`. Runtime: Node 24.20.0, ESM, real node:sqlite.

## Acceptance and analysis

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: retention by trigger and age | `backupConfig` and `snapshotsToPrune` unit tests; clock-injected integration test; shutdown-trigger integration and SIGTERM e2e; invalid env stops `server.js` and `scripts/restore.js` (e2e) | Met |
| AC2: decision, documented | Two `before-change` calls removed; store/assignment integration test shows only the scheduled snapshot, with restore and revert still writing `before-restore`/`before-revert`; runbook "Snapshot retention (#80)" | Met |
| AC3: index | `readFile` spy shows no snapshot body read with a valid index; rebuilt after deletion, three kinds of corruption, and a hand-deleted snapshot file; written atomically with `writeJson` | Met |
| AC4: 200 edits | 200 edits with 40 hourly scheduled snapshots: all 40 survive, 0 `before-change` | Met |

Three test levels: unit (`#80 unit:` x2), integration (`#80 integration:` x5), end-to-end
(`#80 end-to-end:` x3, through `scripts/restore.js` and a spawned `node server.js`).

## Deviations from the plan
- **`server.js` and `lib/store.js` `snapshot()`.** The plan files list `lib/store.js` "the two calls only" and
  does not list `server.js`. Shutdown snapshots were saved as `scheduled`, because `store.snapshot()` ignored
  the trigger, so the plan's "shutdown is a safety snapshot" could not hold. The coordinator approved both
  one-line edits (msg_65c7da9e3034). The default stays `"scheduled"`, so the hourly path is unchanged.
- **README backups section.** Besides the env table, the "Backups and recovery" paragraph said every change
  triggers a snapshot and listed the old `BACKUP_MAX_SNAPSHOTS` default. It was corrected so the README does
  not contradict itself.
- **`scripts/restore.js` unchanged.** The `list-snapshots` line format already fits. It now reads the index
  through `listSnapshots()`.
- **Existing tests updated.** Three existing test files asserted a `before-change` snapshot after an edit.
  They now take a scheduled snapshot first.
- **All three settings are strict.** The plan says "positive integer only; anything else stops startup" for
  `BACKUP_RETENTION_DAYS`. The same rule is applied to `BACKUP_MAX_SAFETY_SNAPSHOTS` and
  `BACKUP_MAX_SNAPSHOTS`, and an empty value means the default. Before, an invalid `BACKUP_MAX_SNAPSHOTS`
  silently fell back to 100.

## Notes for review
- `BACKUP_MAX_SNAPSHOTS` changes meaning, from "all snapshots, default 100" to a hard cap of 1000. This is
  called out in the runbook.
- Old `before-change` files on existing volumes count as safety snapshots and are trimmed to the newest 20
  on the next snapshot.
- `METADATA_TRIGGERS` in `lib/auditEvents.js` still accepts `before-change` for historical audit events.
- No new routes, so `ROUTE_INVENTORY` is unchanged.
