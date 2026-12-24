# Plan and analysis

Read the constitution, the round 5 plan (section "#80", contract K6) and issue #80 before planning.

## Design
- `lib/backups.js` (K6: #80 owns `snapshot()`, retention and pruning, `listSnapshots()` and the index):
  - `backupConfig(env)` parses the three settings strictly (`^[1-9]\d{0,8}$`). It runs in `createBackups`, which
    `createStore` calls while `lib/agentSession.js` loads, so an invalid value stops `server.js` and
    `scripts/restore.js` before they listen or act.
  - `snapshotsToPrune(entries, policy)` is a pure function over index entries: drop scheduled entries older
    than the window, trim safety entries (every trigger except `scheduled`, so old `before-change` files are
    treated as safety) to the newest N, then apply the hard cap to safety entries only. The id just written is
    never pruned, because restore and revert report it as their safety snapshot.
  - `now` is injectable for age tests. New ids never go behind the newest indexed id, so ids stay in
    creation order even within one millisecond.
  - The index is trusted only when its ids equal the snapshot files from `readdir` (cheap, no bodies).
    Otherwise it is rebuilt, which is the only path that parses every file. This also heals races between
    processes that share a clinic volume (server and recovery CLI). The index is written before pruned files
    are removed.
- `lib/store.js`: remove the two `backups.snapshot("before-change")` calls. Coordinator-approved
  (msg_65c7da9e3034): `snapshot(trigger = "scheduled")` passes the trigger through.
- `server.js` (coordinator-approved): the shutdown path passes `"shutdown"` to `store.snapshot`, so shutdown
  snapshots are safety snapshots as the plan says. Before, they were saved as `scheduled`.
- `scripts/restore.js`: the `list-snapshots` output format is unchanged and now comes from the index, so no
  edit was needed.
- Docs: `.env.example`, the README env table and backups section, and the production runbook backups section.

## Clarify, checklist, analyze
- A scheduled snapshot inside its window is never pruned, even when that exceeds the hard cap (plan wording).
- An unknown trigger counts as safety, so it can never crowd out scheduled snapshots.
- AC1 is covered by unit tests (config, policy) and integration tests (clock, store). AC2 by the store
  integration test and the 105-edit CLI e2e. AC3 by the `readFile` spy and rebuild integration test. AC4 by
  the 200-edit integration test.
