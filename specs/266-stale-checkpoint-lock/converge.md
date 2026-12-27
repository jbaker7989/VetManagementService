# Converge: #266 Checkpoint lock ownership (a stale release evicts the current owner)

**Base:** `fix/atomic-stale-checkpoint-lock` at `5f91340`. **State:** working tree, **uncommitted**. The Codex review finding is fixed (below); ready for the Codex re-review. **Node:** v24.20.0. **Host:** Darwin arm64, 10 CPUs.

## Change
| File | Change |
| --- | --- |
| `lib/archive/localLock.js` (new, internal; only `checkpoint.js` imports it) | The directory lock with an owner token. Every removal (release, creation write-failure cleanup, stale reclaim) runs under the one `<lock>.reclaim` guard after a re-read and a match. Reclaim requires the exact observed dead-holder bytes. Release has a bounded guard wait (`GUARD_WAIT_MS = 1000`), and a guard that stays busy leaves the lock in place. |
| `lib/archive/checkpoint.js` | The directory branch of `openCheckpoint` calls `acquireLocalLock`. The handle keeps its `owner`. Every `release()` is a guarded, owner-matched release that still resolves `undefined`. It is safe to repeat and can be retried after a `"guard_busy"` result (no one-shot flag; see "Review fix"). Open-failure cleanup is the owned release. The inline lock code moved to `localLock.js`. The export list is identical to `HEAD`. The database branch (`openDatabaseCheckpoint`) is byte-for-byte unchanged. |
| `test/checkpoint-lock-owner-unit.test.js`, `test/local-lock-unit.test.js`, `test/checkpoint-lock-owner-integration.test.js`, `test/checkpoint-lock-owner-e2e.test.js` (new); `test/helpers/checkpoint-owner-child.js`, `test/helpers/checkpointOwner.js` (new) | The owner-release story. |
| `test/stale-lock-race-unit.test.js`, `test/stale-lock-race-integration.test.js` (new); `test/helpers/staleLockRace.js`, `test/helpers/stale-lock-contender-child.js` (new); `test/cycle3-claude-review.test.js` (C3R #18 rewritten); `test/helpers/claude-review-lock-child.js` (deleted; an evidence copy is kept) | Supporting AC6 cleanup: the held-winner race. |
| `lib/storage/`, `scripts/`, `server.js` | Untouched (`git diff HEAD -- lib/storage scripts server.js` is empty). |

## AC-to-test matrix
| AC | Level | Test | File | Result |
| --- | --- | --- | --- | --- |
| AC3 | Unit | `266 unit (AC3): a stale handle's second release does not remove a later owner's lock` | `test/checkpoint-lock-owner-unit.test.js` | pass |
| AC2 | Unit | `266 unit (AC2): release leaves a lock that another owner now holds byte-for-byte untouched` | same | pass |
| AC2, AC5 | Unit | `266 unit (AC2/AC5): release is idempotent and the next opener acquires after a normal release` | same | pass |
| AC1 | Unit | `266 unit (AC1): every acquisition writes a fresh owner token with pid, host and at` | same | pass |
| AC2 | Unit | `266 unit (AC2): a failed open removes only its own lock and the next opener sees the same checkpoint error` | same | pass |
| AC5 | Unit | `266 unit (AC5): release waits for a busy guard, and leaves the lock in place when the guard never clears` | same | pass |
| AC5 | Unit | `266 unit (AC5): a release that met a stuck guard can be retried on the same handle once the guard clears, and removes only its own lock` (Codex review regression) | same | pass |
| AC4 | Unit | `266 unit (AC4): reclaim removes a dead legacy record without a token, and protected records stay` | same | pass |
| AC2 | Unit | `266 unit (AC2): owner match requires the same token, pid and host; anything else is not the caller's lock` | `test/local-lock-unit.test.js` | pass |
| AC2 | Unit | `266 unit (AC2): a partial creation write is recognised only as a prefix of the creator's own record` | same | pass |
| AC2, AC5 | Unit | `266 unit (AC2/AC5): an owner release removes only a matching record and reports why it left any other` | same | pass |
| AC4 | Unit | `266 unit (AC4): reclaim removes only the exact stale record observed, never one that changed since` | same | pass |
| AC2 | Unit | `266 unit (AC2): creation write-failure cleanup removes only the creator's own partial record` | same | pass |
| AC6 | Unit | `266 unit (AC6): the trial classifier reports overlap only when a holder acquires before the previous holder released` | `test/stale-lock-race-unit.test.js` | pass |
| AC6 | Unit | `266 unit (AC6): the release barrier frees the winner only after every loser has returned` | same | pass |
| AC3, AC5 | Integration (real processes) | `266 integration (AC3/AC5): a stale release from an earlier owner process cannot evict the current owner process, and the next process acquires after the owner releases` | `test/checkpoint-lock-owner-integration.test.js` | pass |
| AC2, AC4 | Integration | `266 integration (AC2/AC4): owner releases racing stale-lock contenders never leave two processes holding` (12 trials × 6 processes) | same | pass |
| AC4 | Integration | `266 integration (AC4): live, remote, unknown-host, malformed and non-integer-pid locks are never reclaimed by a real contender process` | same | pass |
| AC6 | Integration | `C3R #18 integration (real processes, #266 AC6): with the winner held until every loser returns, exactly one of several archivers reclaims a dead archiver's stale lock` (12 trials × 4 processes) | `test/cycle3-claude-review.test.js` | pass |
| AC6, AC5 | Integration | `266 integration (AC6/AC5): after the race winner releases, a fresh archiver process acquires the lock` | `test/stale-lock-race-integration.test.js` | pass |
| AC3, AC7 | E2E (`runArchiveCycle`, directory checkpoint) | `266 e2e (AC3/AC7): a stale checkpoint handle released during a running archive cycle does not let a concurrent cycle in` | `test/checkpoint-lock-owner-e2e.test.js` | pass |
| AC1, AC5, AC7 | E2E | `266 e2e (AC5/AC7): an archive cycle releases its own lock and a later cycle reacquires and continues from the acknowledged sequence` | same | pass |

New or rewritten tests: 15 unit, 5 integration, 2 e2e (constitution III). AC8 is covered by red, green, the mutation check and the gates below.

## Red to green
- **Reproduction** (`evidence/stale-release-repro.log`, rerun in `evidence/baseline.log`): A acquires; A releases; B acquires; A releases again and B's lock is removed; C acquires while B still holds.
- **Behaviour-first red** (`evidence/red.log`, with production code unchanged and `lib/` clean). No behaviour test imports a module that does not exist yet: the owner unit, integration and e2e files import only the existing public API. 12 tests ran, 3 passed (regression guards), 9 failed, and every failure is a behaviour assertion:
  - B's lock does not survive A's stale release: unit, integration and e2e.
  - A contender joins B as a second owner: integration, trial 1 `GOT`.
  - A mismatching release removes another owner's record.
  - There is no `token`.
  - Release does not wait for the guard.
  - A reclaimed legacy lock is not replaced by a tokened record.
- **Pure-helper and harness red** (separate files, so they cannot block the behaviour tests): `test/local-lock-unit.test.js` and `test/stale-lock-race-unit.test.js` failed with `ERR_MODULE_NOT_FOUND` before their modules existed. The AC6 behaviour red is also deterministic and on real processes: `evidence/old-rule-false-positive.mjs` runs the old C3R #18 child twice in sequence (no overlap is possible), and the old rule reports `FAIL (holders = 2)`. The earlier loaded observation is in `evidence/sequential-observation.log`. The same false positive appeared in a real gate: `specs/058-agent-switches/converge.md` line 24 records "C3R stale lock" failing under the loaded PostgreSQL `npm test`.
- **Green** (`evidence/green.log`): `node --test test/checkpoint-lock-owner-unit.test.js test/local-lock-unit.test.js test/checkpoint-lock-owner-integration.test.js test/checkpoint-lock-owner-e2e.test.js test/stale-lock-race-unit.test.js test/stale-lock-race-integration.test.js test/cycle3-claude-review.test.js` gave **30/30 pass** (after the review fix; 29/29 before the regression test was added). C3R #18 now takes about 0.9 s, down from about 9.7 s.

## Review fix (Codex finding)
- **Finding:** `openCheckpoint`'s handle set a one-shot `released` flag *before* `releaseLocalLock` returned. A release that met a stuck guard (`"guard_busy"`) correctly left the lock in place, but every later `release()` on that handle was then a permanent no-op, even after the guard cleared.
- **Red first** (`evidence/red.log`, last section): `266 unit (AC5): a release that met a stuck guard can be retried on the same handle once the guard clears, and removes only its own lock` failed with "the same handle's retried release now removes its own lock" (actual `true`: the lock was still there).
- **Fix:** the flag was removed. Every `release()` runs the guarded, owner-matched release. A repeated release removes nothing once the lock is gone or no longer the handle's own, and a `"guard_busy"` release can be retried. The new test then passes: the stuck-guard release leaves A's lock, the retried release removes it, A's later stale release leaves B's lock, B releases, and C reacquires.

## Mutation check (`evidence/mutation.log`; re-run after the fix; every mutation reverted, `cmp` byte-identical)
| Mutation of `lib/archive/localLock.js` | Owner tests (18) | Reading |
| --- | --- | --- |
| (1) release removes unconditionally (no owner-token match; the pre-fix path-based release) | 11 pass, **7 fail**: U1, U2, the stuck-guard retry, the local-lock release test, I1, I2, E1 | The owner-token match is the single defence, and the reproduction is red at the unit, integration and e2e levels. |
| (2) release does its read-compare-remove outside the shared guard | 15 pass, **3 fail**: the busy-guard test, the stuck-guard retry, the local-lock release test | Guard serialization of release is pinned. |

The first mutation run (before the fix) showed that no test pinned the one-shot flag, and the review then showed the flag was harmful. Both are recorded at the end of `evidence/mutation.log`.

## Gates (`evidence/gates.log`)
| Command | Result | Duration |
| --- | --- | --- |
| T13: `node --test test/archive-unit.test.js test/retention-integration.test.js test/retention-review-fixes.test.js test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js test/archive-reader-integration.test.js test/obs01-metrics-integration.test.js test/retention-tester-retest.test.js` | 42 tests: 35 pass, 0 fail, 7 skipped (all `VET_PG_TEST_URL`-gated) | 1.6 s |
| `git diff HEAD -- lib/storage scripts server.js` | empty (database lock path, CLI and server untouched) | |
| `git diff --check`; `checkpoint.js` export list vs `HEAD` | clean; identical | |
| `npm test` | **1768 tests: 1722 pass, 0 fail, 0 cancelled, 46 skipped** (PostgreSQL-gated) | 109 s |
| `VET_PG_TEST_URL=<throwaway postgres:16> npm test` | **1860 tests: 1860 pass, 0 fail, 0 skipped** | 123 s |
| `npm run test:archive` (self-contained local Object Lock provider) | 17 tests: 16 pass, 0 fail, 1 skipped (PostgreSQL-gated db09-archive) | 19 s |

All of the above are post-fix runs. The pre-fix runs (1767/1721/46, 1859/1859 and 16/1) were equally clean.

**Unrelated failures:** none in any run.

## Compatibility
- **Public API:** the `checkpoint.js` export list is identical to `HEAD`. The handle is still `{ state, commit, release }`, and `release()` resolves `undefined`.
- **Errors:** no new codes or messages. Contention is still `ArchiveError` / `ARCHIVE_LOCKED` / "Archive checkpoint is locked by another archiver" (asserted in U1). `runArchiveCycle` still reports `{ status: "failed", code: "ARCHIVE_LOCKED" }` with one `archive_append_failed` alert (asserted in E1).
- **Lock record:** `{pid, host, at}` becomes `{pid, host, at, token}`, with the same file name and the same 0600 mode. A legacy tokenless dead record is still reclaimed (U7 and the AC6 race start from one). A new build never removes a record that lacks its own token.
- **Guard:** the same file name (`.reclaim`). Release and cleanup now take it too, which adds latency only when it is contended, bounded at 1 s per call. A crash-left guard now also keeps the lock in place on release: the same documented fail-safe as before, cleared by an operator. After that, the same handle's release can be retried, or the lock becomes reclaimable once its process exits.
- **Database location:** unchanged.

## Notes for the reviewer
- **Plan deviation (minor):**
  - The plan's AC7 command `git diff main -- …` was wrong for this worktree: local `main` lags the branch by five already-merged commits. It is corrected to `git diff HEAD -- …` in all artifacts.
  - I2 uses 12 trials × (B + stale A + 4 contenders).
  - The pure-helper tests live in their own file (`test/local-lock-unit.test.js`) so that a missing module never blocks the behaviour red.
- **Timing:** U6 checks that release is still pending 40 ms after it starts while the guard is held. This is a negative check (a slow host only makes it more pending), not synchronisation. All other waits use files or promises with 30 s bounds.
- **Edge cases to review:**
  - `withGuard` maps `ENOENT` on the guard (the checkpoint directory was removed) to "absent". Release then resolves without error, matching the old `rm(..., { force: true })` behaviour. Reclaim throws `ARCHIVE_CHECKPOINT_INVALID`, as the old guard `open` did.
  - An unreadable lock (`EACCES`, for example) is never removed or reclaimed.
  - The two-attempt acquire loop is unchanged.
- **Deferred, outside #266:** negative-PID records are still classified as dead holders. The follow-up draft is in the plan document §8.
- **Before this review:** no commit or push; T16 was open. T16 is now complete as recorded below. The changes remain uncommitted for the authorized push step.

## Independent Codex validation and review
- Focused command: `node --test test/checkpoint-lock-owner-unit.test.js test/checkpoint-lock-owner-integration.test.js test/checkpoint-lock-owner-e2e.test.js test/local-lock-unit.test.js test/stale-lock-race-unit.test.js test/stale-lock-race-integration.test.js test/cycle3-claude-review.test.js` — **30/30 pass**, 0 skipped, 2.9 s.
- Full command: `npm test` — **1768 tests: 1722 pass, 0 fail, 46 PostgreSQL-gated skips**, 107.6 s.
- Review found that `openCheckpoint`'s one-shot release flag prevented retry after a guarded release timed out. Claude removed the flag; token comparison makes repeats safe. The new retry regression, focused suite, ordinary suite, PostgreSQL suite and archive suite passed after the change.
- Reviewed the shared guard for release/reclaim/creation-failure cleanup, token matching before unlink, preserved legacy stale-lock recovery, unchanged database path and public exports, bounded process cleanup, and archive error compatibility. No further blockers found. `git diff --check` is clean.
