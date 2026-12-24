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

## Review fixes (Codex review, commit 2d8ea14, `test/backup-retention-review.test.js`)
1. **Concurrent snapshots exceeded `maxSafetySnapshots` (medium).** Snapshot write, index update and prune now
   run on one module-level promise chain per resolved backups directory, shared by every `createBackups()`
   instance in the process. `listSnapshots()` uses the same chain, because a rebuild writes the index.
   Cross-process use of one data directory is not supported (one server per volume; stop it before restore),
   and the runbook says so. The review test models two instances in **one** process, not two OS processes.
   **Test adjustment:** its `readFile` barrier waited until two index reads were in flight at once. Correct
   serialisation never lets the second read start while the first snapshot holds the directory, so the
   fixed code deadlocked until the 10 s timeout. The barrier now also releases after 250 ms. Against the old
   code the test still fails (2 safety snapshots kept, the interleaving still happens); with the fix it passes.
2. **A failed index write marked the state as backed up (medium).** `lastKey` is recorded only after the
   snapshot file, the index write and pruning all succeed. If the index write fails, the orphan snapshot
   file is removed, so a retry writes a new snapshot, commits its index entry and runs retention.
3. **Invalid index `createdAt` was accepted (low).** Every entry is validated: id format, `createdAt` a
   canonical ISO timestamp equal to the time encoded in the id, trigger `^[a-z][a-z-]{0,39}$`, and
   non-negative integer counts. One invalid entry rebuilds the index from the snapshot bodies. The rebuild
   falls back to the id's timestamp and the trigger `unknown` when a body's values are invalid, so a rebuilt
   index always validates.

## Re-test fixes (Claude re-test, commit 76a42eb, `test/backup-retention-retest.test.js`)
1. **A stray `snapshot-*.json` broke every snapshot, restore and revert (medium).** Only names that
   `snapshot()` could generate count as snapshots: they must match `SNAPSHOT_ID` and encode a real UTC
   time. Any other file is filtered out when listing, so it is never parsed, indexed, validated against or
   pruned. Index entries use the same check.
2. **A prune failure failed a committed snapshot (low).** Once the snapshot file and the index are written,
   each delete failure is logged with the error code only (`backup: snapshot prune deferred (EBUSY)`), and
   the snapshot id is returned. The file is no longer in the index, so the next call sees the mismatch,
   rebuilds and prunes it again. A test in `test/backup-retention.test.js` covers the retry, and also
   checks that a stray file is left untouched.

## Re-test 2 fixes (Claude re-test, commit 936a91b, `test/backup-retention-retest2.test.js`)
The rule: only regular files (readdir entry types and `lstat`, never following symlinks) whose names match
the generated pattern count as snapshots.
1. **Directory, symlink or unreadable file broke every snapshot (medium).** Entries that are not regular
   files are skipped in listing, rebuild and pruning, and counted in a value-free log line. A regular file
   that fails to read (EACCES, EISDIR, invalid JSON) during rebuild is quarantined, never fatal.
2. **Invalid JSON forced a rebuild on every listing (low).** Quarantined files are recorded in the index as
   `{ id, createdAt, trigger: "quarantined", patients: 0, visits: 0 }`, so the index still matches the
   directory and they are not parsed again. They are excluded from `listSnapshots()`, from
   `snapshotsToPrune()` and from `readSnapshot()`, so restore refuses them even after they become readable.
   The runbook tells the operator to remove them. The index is now sorted by id on every write, so a
   quarantined entry dated later than new snapshots cannot put it out of step with the directory.
3. **Symlinks (low).** Following the coordinator's correction (msg_eab879173415), a symlink is never listed,
   read or restored. `readSnapshot` checks `lstat`. Symlinks never enter the index, so pruning never touches
   them or their targets.

`restoreSnapshot()` (owned by #53 under K6) is unchanged. The quarantine check is in `readSnapshot()`, which it
calls. I added an integration test for an EACCES file: quarantined, not listed, kept over both caps, logs
carry counts only, and restore refuses it once readable again.

## Re-test 3 fix (Claude re-test, commit b7e4a18, `test/backup-retention-retest3.test.js`)
**A transient read error permanently quarantined a valid snapshot (low).** A rebuild now quarantines only
definitely bad content: invalid JSON, `EISDIR`, or a body that fails the shape check (an object with
`patients` and `visits` arrays). Any other read error (EMFILE, EIO, EBUSY, EACCES) leaves the entry out of
the index without quarantining it, with a count-only log line. The index then no longer matches the
directory, so the next listing rebuilds and picks the file up once it reads. Quarantined entries keep the
file's `size` and `mtimeMs`; if either changed, the index is rebuilt and the file is checked again.
`readSnapshot()` no longer consults the quarantine mark. It always re-reads the file, so bad content still
fails with `Invalid snapshot`, and a repaired file can be restored.

This reverses one choice from re-test 2. An EACCES file is no longer quarantined: it is a permission problem
the operator can fix, not bad content. My earlier test for it was rewritten to cover the new rule. A
permission error is not quarantined or pruned and is listed once readable. Invalid JSON is quarantined,
logged by count only, refused on restore, and re-checked after the operator repairs it.

## Notes for review
- `BACKUP_MAX_SNAPSHOTS` changes meaning, from "all snapshots, default 100" to a hard cap of 1000. This is
  called out in the runbook.
- Old `before-change` files on existing volumes count as safety snapshots and are trimmed to the newest 20
  on the next snapshot.
- `METADATA_TRIGGERS` in `lib/auditEvents.js` still accepts `before-change` for historical audit events.
- No new routes, so `ROUTE_INVENTORY` is unchanged.
