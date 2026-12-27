# #266 Checkpoint lock ownership: release and reclaim remove only the matching owner's lock

**Issue:** [#266](https://github.com/jbaker7989/VetManagementService/issues/266) · **Labels:** bug, P1, pts:8.
**Plan:** `docs/product/02-planning-and-alignment/plan-atomic-stale-checkpoint-lock.md`. Spec Kit record: `spec.md`, `clarify.md`, `plan.md`, `tasks.md`, `checklists/requirements.md`, `analysis.md`, `evidence/`. `converge.md` is written at implementation time.
**Production scope:** `lib/archive/checkpoint.js` and a new internal `lib/archive/localLock.js`, covering the directory (filesystem) lock only. The database lock path (`openDatabaseCheckpoint` and `authority.acquireLock`) is untouched.

## Story
As an operator relying on one archiver per clinic and lane, I want a checkpoint lock to be removable only by the owner that acquired it. A stale or repeated `release()` from an earlier handle must never delete a later owner's lock and let a second archiver in.

## The proven defect
A directory checkpoint handle's `release()` is `rm(<clinic>.lock, { force: true })`. It removes whatever lock file is at that path, with no ownership check. The lock record (`{pid, host, at}`) also carries no per-acquisition identity, so two acquisitions by one process cannot be told apart. Reproduced through the public API on base `5f91340` (`evidence/stale-release-repro.mjs`, `evidence/stale-release-repro.log`):

| Step | Call | Result |
| --- | --- | --- |
| 1 | `A = await openCheckpoint(dir, { clinicId: "north" })` | acquired; lock `{"pid":27305,"host":"<host>","at":"…45.827Z"}` |
| 2 | `await A.release()` | lock removed |
| 3 | `B = await openCheckpoint(dir, { clinicId: "north" })` | acquired; B owns lock `{…,"at":"…45.836Z"}` |
| 4 | `await A.release()` (a stale handle releasing a second time) | **B's lock removed** (`lock=<absent>`) while B still holds |
| 5 | `C = await openCheckpoint(dir, { clinicId: "north" })` | **acquired while B still holds: two owners** |

The removal is path-based, so it does not matter whether A, B and C share a process. The integration test reproduces the same sequence across separate processes. The current product callers (`lib/archive/delivery.js:197`, `lib/archive/reconcile.js:111`, `lib/archive/retained.js:191`) each release once in a `finally`. The defect is in the public checkpoint-handle contract: any caller, retry wrapper or future code path that releases twice, or releases late, evicts the current owner.

## What this story does not claim
Planning found **no** overlapping-owner schedule in stale-lock *reclamation*. Reclamation is already serialized by the `.reclaim` guard with a re-read. In 300/300 held-winner trials, a stale lock was reclaimed by exactly one owner (`evidence/barrier-trials.log`). The intermittent double `GOT` in the C3R #18 test was a **valid sequential reacquisition after release**, with 0 overlaps in 31 such trials (`evidence/sequential-observation.log`). Correcting that test's exactly-one-`GOT` assertion is supporting regression cleanup (AC6). It is not evidence of a reclamation race.

## Acceptance criteria
- **AC1 Unique owner token.** Every successful directory-lock acquisition writes a record with a fresh unguessable `token` (`crypto.randomUUID()`) alongside `pid`, `host` and `at`. Two acquisitions never share a token, even within one process. The handle remembers its own token.
- **AC2 Release removes only its own lock.** `release()` takes the same `.reclaim` guard that reclamation uses. Under the guard it re-reads the lock and removes it only if the record's `token`, `pid` and `host` match the handle's. Otherwise the record is left byte-for-byte untouched. Repeating it is safe: the owner-token match under the guard makes a repeated release remove nothing once the lock is no longer the handle's own, and a release that met a stuck guard (`"guard_busy"`) can be retried on the same handle once the guard clears. There is no per-handle one-shot flag (removed after the Codex review: setting it before a `guard_busy` result made every later release a permanent no-op). Every other removal follows the same rule. The open-failure cleanup in `openCheckpoint` (after `readCheckpoint` throws) uses the same owned removal. The creation write-failure cleanup (after `open wx` succeeded but the write or sync failed) closes the handle and, under the guard, removes the file only if its content is still a prefix of the creator's own record bytes. Today that path leaves an empty lock behind that is refused forever.
- **AC3 A stale or double release cannot admit a second owner.** After the five-step sequence above, step 4 leaves B's lock unchanged and step 5 is refused with `ARCHIVE_LOCKED`. This holds in one process, across separate processes, and through the public archive entry point (`runArchiveCycle`).
- **AC4 Reclaim removes only the observed stale record.** Reclamation, under the guard, removes the lock only if the re-read record is byte-identical to the record observed as stale, and that record is a well-formed dead same-host holder. A record that changed between observation and the guard is not removed, and the contender gets `ARCHIVE_LOCKED`. Live, remote, unknown-host, malformed (non-JSON or empty) and non-integer-PID records stay protected, as today. Legacy records without a `token` are still reclaimable when their holder is dead.
- **AC5 Normal release and reacquisition.** The owner's single `release()` removes its lock, and the next contender (same process, another process, or a later archive run) acquires. Release still resolves `undefined` and does not throw a new archive error. If the guard stays busy past a bounded wait (only a `.reclaim` file left by a crash can cause that), release leaves the lock in place. That is the existing fail-safe `ARCHIVE_LOCKED` posture, which an operator clears.
- **AC6 C3R #18 race regression measures exclusivity (supporting cleanup).** The real-process stale-lock race holds the winner until every loser has returned. It asserts exactly one owner and no overlapping ownership intervals, and every other contender gets `NO ARCHIVE_LOCKED`. Post-release reacquisition is asserted in its own test, never counted as a breach. No fixed 300 ms hold or 400 ms start wait remains.
- **AC7 Compatibility.** Public exports, signatures and return shapes of `lib/archive/checkpoint.js` are unchanged. Error codes and messages are unchanged (`ARCHIVE_LOCKED`, `ARCHIVE_CHECKPOINT_INVALID`). The lock file name and the guard file name are unchanged, and the record only gains a field. The database lock path and its tests are unchanged. The existing archive, retention and DB-07 suites pass.
- **AC8 Tests and process.** The tests are written first, and the defect reproduces red before the fix. The tests below cover unit, real-filesystem multi-process integration, and public-entry e2e. A mutation check (restoring path-based release) turns them red. The focused tests and `npm test` pass, and any unrelated failure is recorded and triaged.

## Required automated tests
| AC | Level | Test (planned name) | File |
| --- | --- | --- | --- |
| AC3 | Unit | `266 unit (AC3): a stale handle's second release does not remove a later owner's lock` (the five-step reproduction, through `openCheckpoint`) | `test/checkpoint-lock-owner-unit.test.js` (new) |
| AC2 | Unit | `266 unit (AC2): release leaves a lock that another owner now holds byte-for-byte untouched` | same |
| AC2, AC5 | Unit | `266 unit (AC2/AC5): release is idempotent and the next opener acquires after a normal release` | same |
| AC1 | Unit | `266 unit (AC1): every acquisition writes a fresh owner token with pid, host and at` | same |
| AC2 | Unit | `266 unit (AC2): a failed open removes only its own lock and the next opener sees the same checkpoint error` | same |
| AC5 | Unit | `266 unit (AC5): release waits for a busy guard, and leaves the lock in place when the guard never clears` | same |
| AC5 | Unit | `266 unit (AC5): a release that met a stuck guard can be retried on the same handle once the guard clears, and removes only its own lock` (Codex review regression) | same |
| AC4 | Unit | `266 unit (AC4): reclaim removes a dead legacy record without a token, and protected records stay` | same |
| AC2 | Unit | `266 unit (AC2): owner match requires the same token, pid and host; anything else is not the caller's lock` | `test/local-lock-unit.test.js` (new; internal `lib/archive/localLock.js`) |
| AC2 | Unit | `266 unit (AC2): a partial creation write is recognised only as a prefix of the creator's own record` | same |
| AC2, AC5 | Unit | `266 unit (AC2/AC5): an owner release removes only a matching record and reports why it left any other` | same |
| AC4 | Unit | `266 unit (AC4): reclaim removes only the exact stale record observed, never one that changed since` | same |
| AC2 | Unit | `266 unit (AC2): creation write-failure cleanup removes only the creator's own partial record` | same |
| AC6 | Unit | `266 unit (AC6): the trial classifier reports overlap only when a holder acquires before the previous holder released` | `test/stale-lock-race-unit.test.js` (new) |
| AC6 | Unit | `266 unit (AC6): the release barrier frees the winner only after every loser has returned` | same |
| AC3, AC5 | Integration | `266 integration (AC3/AC5): a stale release from an earlier owner process cannot evict the current owner process, and the next process acquires after the owner releases` | `test/checkpoint-lock-owner-integration.test.js` (new) |
| AC2, AC4 | Integration | `266 integration (AC2/AC4): owner releases racing stale-lock contenders never leave two processes holding` | same |
| AC4 | Integration | `266 integration (AC4): live, remote, unknown-host, malformed and non-integer-pid locks are never reclaimed by a real contender process` | same |
| AC6 | Integration | `C3R #18 integration (real processes, #266 AC6): with the winner held until every loser returns, exactly one of several archivers reclaims a dead archiver's stale lock` (rewrite) | `test/cycle3-claude-review.test.js` |
| AC6, AC5 | Integration | `266 integration (AC6/AC5): after the race winner releases, a fresh archiver process acquires the lock` | `test/stale-lock-race-integration.test.js` (new) |
| AC3, AC5, AC7 | E2E | `266 e2e (AC3/AC7): a stale checkpoint handle released during a running archive cycle does not let a concurrent cycle in` | `test/checkpoint-lock-owner-e2e.test.js` (new) |
| AC5, AC7 | E2E | `266 e2e (AC5/AC7): an archive cycle releases its own lock and a later cycle reacquires and continues from the acknowledged sequence` | same |

## Out of scope
- **Negative-PID validation.** `process.kill(-n, 0)` throws `ESRCH`, so a corrupt record with a negative PID is classified as a dead holder. This is a separate follow-up issue, outside #266. Proposed text is in the plan document §8.
- Changing the creation primitive (for example, temp file plus `link`). `open wx` stays. The window between create and write is already protected, because an empty record is treated as malformed. The write-failure cleanup above covers the leftover file.
- Automatic recovery from a `.reclaim` file left by a crash (unchanged fail-safe).
- The database lock path, `scripts/archive.js` and the other callers.
