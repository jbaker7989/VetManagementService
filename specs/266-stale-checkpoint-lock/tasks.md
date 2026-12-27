# Tasks: #266

Run these in order. Write tests before the code they exercise (constitution II). The first red test reproduces the reported defect: a stale release evicts the current owner.

- [x] T0 Planning. Read the constitution, the issue, `lib/archive/checkpoint.js`, its callers, the C3R #18 test and its helper. Record the evidence: `evidence/stale-release-repro.{mjs,log}` (the defect), `evidence/sequential-observation.*` and `evidence/barrier-trials.*` (the C3R #18 false positive; no reclaim overlap).
- [x] T1 Baseline. `node --test test/cycle3-claude-review.test.js test/archive-unit.test.js test/retention-integration.test.js test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js 2>&1 | tee specs/266-stale-checkpoint-lock/evidence/baseline.log`. Then rerun `node specs/266-stale-checkpoint-lock/evidence/stale-release-repro.mjs` once and confirm that step 5 still says `ACQUIRED while B still holds`.

### Red (tests first)
- [x] T2 **Unit, `test/checkpoint-lock-owner-unit.test.js`** (AC1 to AC5). Use a real temporary directory, in one process.
  1. `266 unit (AC3): a stale handle's second release does not remove a later owner's lock`. This is the five-step sequence. Assert that after step 4 the lock bytes equal B's record, and that step 5 rejects with `{ name: "ArchiveError", code: "ARCHIVE_LOCKED", message: "Archive checkpoint is locked by another archiver" }`. **Expected red: C acquires** (the defect itself, not a missing module).
  2. `266 unit (AC2): owner match removes the lock, and owner mismatch (another token, pid or host) leaves it byte-for-byte untouched`. Test `ownsRecord` as a pure function, and `releaseLocalLock` returning `"released"` or `"not_owner"`.
  3. `266 unit (AC2/AC5): release is idempotent and the next opener acquires after a normal release`. Call `release()` twice. The lock is absent, and the next `openCheckpoint` acquires. (Expected red only through test 1's sequence; the single-handle behaviour already passes today.)
  4. `266 unit (AC1): every acquisition writes a fresh owner token with pid, host and at`. Two successive acquisitions produce two distinct UUID tokens. **Expected red: no `token` field.**
  5. `266 unit (AC2): a failed open and a failed creation write remove only the creator's own lock`. Test `isOwnPartialRecord` (empty string, a prefix, our full bytes, and another token's bytes). Through `openCheckpoint`: a corrupt `north.checkpoint.json` gives `ARCHIVE_CHECKPOINT_INVALID`, no lock remains, and the next opener gets the same error, not `ARCHIVE_LOCKED`.
  6. `266 unit (AC5): release waits for a busy guard, and leaves the lock in place when the guard never clears`. Pre-create `north.lock.reclaim`. In case (a), remove it after about 50 ms: `release()` resolves and the lock is gone. In case (b), never remove it: `release()` resolves `undefined` within the bound, the lock is still present, and a new opener gets `ARCHIVE_LOCKED`.
  7. `266 unit (AC4): reclaim removes a dead legacy record without a token and refuses a record that changed after it was observed`. Check a legacy `{pid: dead, host}` record is reclaimed. Check the changed case with the pure comparison: an observed text that differs from the current text is refused.
  Run `node --test test/checkpoint-lock-owner-unit.test.js 2>&1 | tee specs/266-stale-checkpoint-lock/evidence/red.log`. **Expected:** tests 1 and 4 fail on behaviour. Tests importing `lib/archive/localLock.js` fail with `ERR_MODULE_NOT_FOUND`. Record both reasons.
- [x] T3 **Integration, `test/checkpoint-lock-owner-integration.test.js`** plus `test/helpers/checkpoint-owner-child.js` (AC2 to AC5). Use real child processes on a real directory. Each child takes commands (`acquire`, `release`, `exit`) from files in its sync directory and reports each step on one JSON line.
  1. `266 integration (AC3/AC5): a stale release from an earlier owner process cannot evict the current owner process, and the next process acquires after the owner releases`.
     - Process A runs `acquire`, then `release`, and stays alive holding the stale handle.
     - Process B runs `acquire` and holds.
     - A runs `release` again.
     - Process C runs `acquire` and must get **`NO ARCHIVE_LOCKED`**, with B's lock bytes unchanged.
     - B runs `release`. Process D runs `acquire` and gets `GOT`, then releases. The lock is absent at the end.
     **Expected red: C reports `GOT`.**
  2. `266 integration (AC2/AC4): owner releases racing stale-lock contenders never leave two processes holding`. In each of 12 trials, B holds, the stale handle A releases, and 4 contenders (all ready-synchronised) start at `go`. Every contender gets `NO ARCHIVE_LOCKED` while B holds. **Expected red: contenders acquire.**
  3. `266 integration (AC4): live, remote, unknown-host, malformed and non-integer-pid locks are never reclaimed by a real contender process`. Records: `{pid: process.pid, host}`, `{pid: dead, host: "other-host"}`, `{pid: dead}`, `"{not json"`, `""` and `{pid: 1.5, host}`. Each gets `NO ARCHIVE_LOCKED`, and the bytes are unchanged. (It passes today; it is a regression guard.)
- [x] T4 **E2E, `test/checkpoint-lock-owner-e2e.test.js`** (AC3, AC5, AC7). Use `runArchiveCycle` with a directory `checkpointDir`, a real SQLite store (`prescriptionStore`) with synthetic events, the in-memory WORM writer, a signer and `memoryAlerts`.
  1. `266 e2e (AC3/AC7): a stale checkpoint handle released during a running archive cycle does not let a concurrent cycle in`.
     - Take `H = openCheckpoint(dir)` and `H.release()`.
     - Start run A, paused in `hooks.beforeSend`.
     - Call `H.release()` again.
     - Run B must return `{ status: "failed", code: "ARCHIVE_LOCKED" }` and emit one `archive_append_failed` alert with code `ARCHIVE_LOCKED`. The writer must have no puts from B.
     - Resume A: it returns `status: "ok"`.
     **Expected red: B proceeds**, because it acquires the lock.
  2. `266 e2e (AC5/AC7): an archive cycle releases its own lock and a later cycle reacquires and continues from the acknowledged sequence`.
     - Run A returns `ok`, and no lock file remains.
     - Add events. Run C returns `ok`, and its `archivedEvents` covers only the new events.
     - `readCheckpoint(...).lastSequence` equals the store's last sequence, and no `.lock` or `.reclaim` file remains.
  Append the results to `evidence/red.log`.

### Green
- [x] T5 Create `lib/archive/localLock.js`, starting with the pure helpers (`lockRecord`, `holderOf`, `deadLocalHolder`, `ownsRecord`, `isOwnPartialRecord`). Unit tests 2, 5 and 7 (pure parts) go green.
- [x] T6 Add `withGuard`. Then move `reclaimStaleLock` onto it, comparing the observed bytes (T2.7).
- [x] T7 Add `acquireLocalLock`: token, `close` in `finally`, and write-failure cleanup under the guard (T2.4, T2.5).
- [x] T8 Add `releaseLocalLock` with its bounded guard wait. Wire `checkpoint.js` to it: `openCheckpoint` keeps `owner`, every `release()` is a guarded owner-matched release (safe to repeat and to retry after `"guard_busy"`; the one-shot flag was removed after the Codex review), open-failure cleanup uses it, and the old inline lock code is removed (T2.1, T2.3, T2.6, T3, T4).
- [x] T9 Run `node --test test/checkpoint-lock-owner-unit.test.js test/checkpoint-lock-owner-integration.test.js test/checkpoint-lock-owner-e2e.test.js 2>&1 | tee specs/266-stale-checkpoint-lock/evidence/green.log`.

### Supporting cleanup: the C3R #18 false-positive lifetime `GOT` assertion (AC6)
- [x] T10 Red: write `test/stale-lock-race-unit.test.js`:
  - `266 unit (AC6): the trial classifier reports overlap only when a holder acquires before the previous holder released`. Use the recorded schedules from `evidence/sequential-observation.log`. Assert they classify as `"sequential"`, and that the old rule (`holders === 1`) rejects them.
  - `266 unit (AC6): the release barrier frees the winner only after every loser has returned`. Covers `shouldRelease`.
  Expected red: `ERR_MODULE_NOT_FOUND` for `test/helpers/staleLockRace.js`.
- [x] T11 Write `test/helpers/staleLockRace.js` and `test/helpers/stale-lock-contender-child.js`. Rewrite C3R #18 in `test/cycle3-claude-review.test.js`: 12 trials × 4 processes, with a ready barrier and a held winner. Assert `classifyTrial(...) === "one"` and that all losers report `NO ARCHIVE_LOCKED`. Add `test/stale-lock-race-integration.test.js`: `266 integration (AC6/AC5): after the race winner releases, a fresh archiver process acquires the lock`. Delete `test/helpers/claude-review-lock-child.js` once `grep -rn claude-review-lock-child test` is empty. Then run `node --test test/stale-lock-race-unit.test.js test/stale-lock-race-integration.test.js test/cycle3-claude-review.test.js`.

### Verification
- [x] T12 Mutation check (evidence only, reverted afterwards). In `releaseLocalLock`, replace the owner match with an unconditional `rm(file, { force: true })`. Rerun T9: T2.1, T3.1, T3.2 and T4.1 must fail. Record the output in `evidence/mutation.log`, revert, then run `git diff --stat -- lib` and confirm it shows only the intended changes.
- [x] T13 Run `node --test test/archive-unit.test.js test/retention-integration.test.js test/retention-review-fixes.test.js test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js test/archive-reader-integration.test.js test/obs01-metrics-integration.test.js`. This covers the existing archive and DB-07 lock behaviour (AC7). Confirm with `git diff HEAD -- lib/storage scripts server.js` that it is empty.
- [x] T14 Run `git diff --check`, then `npm test` (record pass, fail and skip counts and the duration). Also run `npm test` with a disposable PostgreSQL 16 if the round runs PG. Run `npm run test:archive` only when provider credentials are configured; otherwise record "not run". Triage and record each unrelated failure with its test name and first error, and never count it as a pass.
- [x] T15 Write `converge.md`: an AC-to-test matrix with results, the red-to-green record, the mutation result, the gate results, and the compatibility notes.
- [x] T15a Codex review finding (fixed): `release()` set its one-shot flag before `releaseLocalLock` succeeded, so a `"guard_busy"` release made every later release on that handle a no-op. Red first: `266 unit (AC5): a release that met a stuck guard can be retried on the same handle once the guard clears, and removes only its own lock` failed ("the same handle's retried release now removes its own lock": actual true). Fix: the flag was removed. Then the focused suites, the mutation check, `npm test`, the PostgreSQL `npm test` and `npm run test:archive` were re-run (`evidence/red.log`, `green.log`, `mutation.log`, `gates.log`).
- [x] T16 Independent Codex review of the diff, focused on ownership races, stale identity, unsafe cleanup, guard handling, error compatibility and edge cases. The one-shot release flag was removed after review; retry and owner-token tests pass. Codex reran the 30 focused tests and `npm test` (1768 tests: 1722 pass, 0 fail, 46 PostgreSQL-gated skips).

## Test map (constitution III)
| AC | Unit | Integration (real fs + processes) | E2E (`runArchiveCycle`, directory checkpoint) |
| --- | --- | --- | --- |
| AC1 owner token | T2.4 | T3.1 (the records of B and D differ) | T4.2 (the lock record of run C differs from run A's) |
| AC2 owner-only removal | T2.2, T2.5 | T3.1, T3.2 | T4.1 |
| AC3 stale release cannot admit a second owner | T2.1 | T3.1, T3.2 | T4.1 |
| AC4 reclaim exact record, protected holders | T2.7 | T3.3 | T4.1 (live run A protected) |
| AC5 normal release and reacquisition, fail-safe guard | T2.3, T2.6 | T3.1 (D acquires), T11 reacquisition | T4.2 |
| AC6 C3R #18 exclusivity (supporting) | T10 | T11 (C3R #18 rewrite) | T4.1 (concurrent cycle refused while A holds) |
| AC7 compatibility | T2.1 (error shape) | T13 existing suites | T4.1 and T4.2 (`status` and `code` shape, alert) |
| AC8 tests and process | T2 red | T3 red | T4 red; T12 mutation; T14 gate |
