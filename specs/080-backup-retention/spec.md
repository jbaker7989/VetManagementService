# #80: Scheduled backups must survive edits

Issue: https://github.com/jbaker7989/VetManagementService/issues/80 (Bug, P1, 3 pts)

## Problem
`store.mutate()` and `assignOpenVisit()` wrote a full `before-change` snapshot on every edit. Retention kept
only the newest `BACKUP_MAX_SNAPSHOTS` (100) files of any trigger, so after about 100 edits every hourly
`scheduled` snapshot had been deleted and point-in-time recovery could not reach this morning.
Reproduced: one scheduled snapshot, 105 edits, the recovery CLI lists 100 `before-change` snapshots and no
scheduled one.

## Acceptance criteria
1. **AC1: retention by trigger and age.** `scheduled` snapshots are kept for `BACKUP_RETENTION_DAYS`
   (default 30). Safety snapshots (`before-restore`, `before-revert`, `shutdown`) are kept as the newest
   `BACKUP_MAX_SAFETY_SNAPSHOTS` (default 20). `BACKUP_MAX_SNAPSHOTS` (default 1000) is an overall hard cap
   that prunes the oldest safety snapshots first and never a scheduled snapshot inside its window. Each
   setting is a positive integer; empty means the default; anything else stops startup.
2. **AC2: decision.** Pre-change snapshots are dropped. The SQLite authority already keeps a protected
   before/after revision for every change, and revert uses those. `before-restore` and `before-revert`
   safety snapshots stay. Documented in the production runbook.
3. **AC3: index.** `listSnapshots()` reads `backups/index.json` (`{ id, createdAt, trigger, patients, visits }`)
   and never opens snapshot bodies while it is valid. The index is written atomically on every snapshot and
   prune, and rebuilt from the files if it is missing, corrupt or does not match the files on disk.
4. **AC4: tests.** 200 edits plus hourly scheduled snapshots leave every scheduled snapshot inside the window.

## Out of scope
`restoreSnapshot()`, `revertChange()`, the prescription guard and CLI restore/revert arguments (#53, K6).
