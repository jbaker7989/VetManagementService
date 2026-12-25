# Tasks and acceptance mapping

- [x] Read the constitution, the round 8 plan (#36 section) and the issue. Clarify, checklist and analyze are recorded in spec.md and plan.md.
- [x] Find the race (AC1). The child held its lock for a fixed 600 ms, and the parent asserted that its open took at least 300 ms. A parent delayed by more than about 300 ms after "held" fails. There is no production cause (AC4).
- [x] Unit (AC1): `#36 unit: waitForLine resolves only on the complete line, even split across chunks`, `... rejects, with what was read, when the stream ends or the bound passes`, and `#36 unit: isPending tells a waiting promise from a settled one` (`test/open-race.test.js`).
- [x] Integration (AC1, AC2):
  - The rewritten `review #15 integration: opening while another process is creating the database waits instead of failing` (`test/cycle1-review.test.js`). Real child process, real SQLite: the open is pending while the lock is held, finishes only after the release, lists both patients, and runs one `storage.migrate`.
  - New `#36 integration: the child holds the lock until it is told to release, however long that takes`: still held after 800 ms, longer than the old fixed hold, then exits 0 on release.
- [x] E2E (AC2): `#36 e2e: node server.js started while another process creates the database becomes ready once the lock is released`. The real server on `VET_DATA_DIR` gives `/readyz` 503 while the lock is held, then 200 after the release. No storage failure is logged, both patients are present, and the import ran once.
- [x] Stability loop (AC3), the required suites, and converge.

## Failing-first evidence

1. **Before the helper existed:** both files failed to load (`ERR_MODULE_NOT_FOUND: test/helpers/child-signal.js`). Result: 0 of 2 files passed.
2. **With the helper, before the child change** (`hold-new` still timer-based): 3 of 6 targeted tests passed (the unit tests) and 3 failed for the expected reason:
   - `review #15 integration ...`: `AssertionError: the open waits while the other process holds the lock`. The old child let go on a timer, so the open finished without waiting.
   - `#36 integration ...`: `AssertionError: the holder waits for the release signal, not a timer`.
   - `#36 e2e ...`: `AssertionError: not ready while the database is still being created elsewhere`.
3. **Deterministic reproduction of the reported flake.** The original test (from HEAD), with a 350 ms delay injected between "held" and the parent's open to stand in for a loaded host, failed with the exact assertion from the issue: `AssertionError: the open waited for the other process's lock` (0 of 1). The scratch copy was deleted afterwards.
   - 24 parallel runs of the original test under CPU load did not reproduce it, which matches the issue's "rare under load".
4. **After the child change:** all 6 targeted tests pass. The new test also passes with 350 ms injected before the open plus 2,000 ms more before `listPatients` (2.35 s of parent delay). The old design could not tolerate that.

## Stability loop (AC3)

Script: `stress36.sh`, kept in the session scratchpad.
- **Load:** the rest of the suite, `node --test --test-concurrency=4 <every test/*.test.js except the two race files>`, runs in a loop in the background.
- **Runs:** `node --test test/cycle1-review.test.js test/open-race.test.js`, run 50 times in sequence.

Result: **50 of 50 runs passed, 0 failed.** Each run was 14 of 14 tests, taking 2.7 s to 5.6 s under load. The background load completed two full passes of 1006 of 1006 tests during the loop.
