# Tasks and acceptance mapping

- [x] Read the constitution, round 5 plan, K6 and issue #80.
- [x] Write failing tests in `test/backup-retention.test.js`:
  - Unit: `backupConfig` defaults and strict positive integers (AC1).
  - Unit: `snapshotsToPrune`, age for scheduled, count for safety, hard cap, the just-written id (AC1).
  - Integration: 200 edits plus hourly scheduled snapshots, all 40 survive, no `before-change` (AC2, AC4).
  - Integration: age pruning with an injected clock and the safety count (AC1).
  - Integration: `listSnapshots` reads no snapshot body with a valid index (`readFile` spy), and rebuilds
    after the index is deleted, corrupt or out of step with the files (AC3).
  - Integration: edits and check-in assignment take no snapshot; restore and revert keep their safety
    snapshots (AC2).
  - Integration: shutdown snapshots keep their trigger and are pruned by count, not age (AC1).
  - End-to-end: after 105 edits the recovery CLI lists the morning scheduled snapshot and restores it (AC2, AC4).
  - End-to-end: an invalid setting stops `node server.js` and the recovery CLI (AC1).
  - End-to-end: SIGTERM on `node server.js` writes a `shutdown` snapshot (AC1).
- [x] Run red and record the evidence (below).
- [x] Implement `lib/backups.js`, remove the two store calls, pass the trigger through.
- [x] Update the existing tests that asserted `before-change` snapshots (`test/backups.test.js`,
      `test/assign-veterinarian.test.js`, `test/storage-e2e.test.js`). They now take a scheduled snapshot first,
      which is the supported recovery path.
- [x] Update `.env.example`, `README.md` and `docs/devops/production-runbook.md`.
- [x] Run every required suite and converge.
- [x] One local commit with the required co-author line. No push, PR or issue changes.

## Failing-first evidence

`node --test test/backup-retention.test.js` before the implementation: **8 tests, 0 passed, 8 failed.**
- Both unit tests: `TypeError: backupsModule.backupConfig is not a function` and
  `... snapshotsToPrune is not a function`.
- 200 edits: `edits no longer write before-change snapshots`, actual 83, expected 0. The scheduled ids
  were evicted.
- Age pruning: the listed ids included the `before-change` snapshots and nothing aged out.
- Index: `ENOENT ... backups/index.json`.
- Store edits: triggers were `[ 'scheduled', 'before-change' ]`.
- 105-edit CLI e2e: 100 lines, all `before-change`; the morning scheduled snapshot was gone (the reported bug).
- Invalid env e2e: the server started (`catalog flags: ...` output) instead of failing with
  `BACKUP_RETENTION_DAYS must be a positive integer`.

The shutdown tests, added after the coordinator approved the `store.js`/`server.js` edits, were run with those
two lines reverted: **2 tests, 0 passed, 2 failed.** Triggers were `[ 'scheduled', 'scheduled', 'scheduled' ]`,
and the CLI listed the shutdown snapshot as `scheduled`.

After the implementation, 5 existing tests failed because they asserted the removed `before-change`
snapshot. They were updated as listed above.

## Review round (Codex, 2d8ea14)
- [x] `node --test test/backup-retention-review.test.js` on f759784: **4 tests, 1 passed, 3 failed.** The
      concurrent test kept 2 safety snapshots with a cap of 1. The retry after EIO returned `null`. The index
      with `createdAt: "not-a-timestamp"` was trusted.
- [x] Fixed per-directory serialisation, the retry after an index failure, and full entry validation.
- [x] The concurrency barrier deadlocked under correct serialisation; I added a 250 ms release (converge.md).
      Verified it still fails on the old `lib/backups.js` (actual 2) and passes with the fix.

## Re-test round (Claude, 76a42eb)
- [x] `node --test test/backup-retention-retest.test.js` on 108aff5: **4 tests, 1 passed, 3 failed.** The
      stray-file test hit `RangeError: Invalid time value`, the prune-failure test hit
      `Synthetic prune failure`, and the CLI restore exited 1 with `error: Invalid time value`.
- [x] Ignored non-generated snapshot names everywhere. Made a prune failure non-fatal, logged and retried.
      Added a retry and stray-file integration test.

## Re-test 2 round (Claude, 936a91b)
- [x] `node --test test/backup-retention-retest2.test.js` on 0e1c28b: **6 tests, 3 passed, 3 failed.** Invalid
      JSON was re-parsed on every listing, a generated-name directory hit `EISDIR`, and a symlink to an outside
      file was listed.
- [x] Regular files only (lstat), quarantine in the index, and no symlink following. Added an EACCES
      quarantine test.

## Re-test 3 round (Claude, b7e4a18)
- [x] `node --test test/backup-retention-retest3.test.js` on 61aeae4: **1 test, 0 passed, 1 failed.** After one
      injected EMFILE, the valid morning snapshot stayed hidden (`actual: []`).
- [x] Quarantine only bad content. Defer transient and permission errors to the next rebuild. Re-check
      quarantined files by size and mtime. `readSnapshot` always re-reads.
- [x] Rewrote my EACCES quarantine test for the new rule.

## Final results (Node 24.20.0)
- `node --test test/backup-retention*.test.js` (five files): 27/27 pass.
- `npm test`: 820 tests, 820 pass, 0 fail.
- `npm run test:eval -- --replay`: PASS, 36 cases, capture 100%, safety 100%.
- `npm run test:eval -- --suite rx --replay`: PASS, 23 cases.
- `npm run test:browser`: not run; no UI changes.
