# Plan: #266 checkpoint lock ownership (a stale release evicts the current owner)

**Issue:** [#266](https://github.com/jbaker7989/VetManagementService/issues/266) · **Branch:** `fix/atomic-stale-checkpoint-lock` (base `5f91340`)
**Spec Kit:** `specs/266-stale-checkpoint-lock/` (`spec.md`, `clarify.md`, `plan.md`, `tasks.md`, `checklists/requirements.md`, `analysis.md`, `evidence/`)
**Status:** planning complete. No production or test code has changed, and nothing is committed.

## 1. The bug
#266 is a production bug in releasing the **local (directory) checkpoint lock** in `lib/archive/checkpoint.js`. A handle's `release()` is `rm(<clinic>.lock, { force: true })`. It removes whatever lock is at that path. The lock record `{pid, host, at}` has no per-acquisition identity, so a stale release unlinks the current owner's lock and lets a second archiver in.

**Reproduction** (public API, real filesystem, base `5f91340`; `node specs/266-stale-checkpoint-lock/evidence/stale-release-repro.mjs`; output in `evidence/stale-release-repro.log`):

| Step | Call | Observed |
| --- | --- | --- |
| 1 | `A = await openCheckpoint(dir, { clinicId: "north" })` | acquired: `{"pid":27305,"host":"<host>","at":"2026-12-27T20:29:45.827Z"}` |
| 2 | `await A.release()` | `lock=<absent>` |
| 3 | `B = await openCheckpoint(dir, { clinicId: "north" })` | acquired: `{"pid":27305,"host":"<host>","at":"…45.836Z"}` (B owns) |
| 4 | `await A.release()` (again, from a stale handle) | **`lock=<absent>`: B's lock removed** |
| 5 | `C = await openCheckpoint(dir, { clinicId: "north" })` | **acquired while B still holds**: two owners |

The records written in steps 1 and 3 differ only in `at`. Nothing ties a handle to its own record.

**Scope:** the directory lock only. The database location (`openDatabaseCheckpoint` → `authority.acquireLock`: SQLite fenced lease, PostgreSQL advisory lock) is a different primitive and is untouched. `scripts/archive.js` always uses it.

**What is not claimed:** stale-lock **reclamation** does not admit overlapping owners on the evidence. It is serialized by the `.reclaim` guard with a re-read. Held-winner trials gave 300/300 single owners (`evidence/barrier-trials.log`). The intermittent double `GOT` in C3R #18 is a valid **sequential** reacquisition after its 300 ms release: 0 overlaps in 31 trials (`evidence/sequential-observation.log`). Correcting that test is supporting coverage (AC6).

## 2. GitHub issue #266 (created and updated)
> **Title:** Bug: a stale checkpoint lock release can delete the current owner's lock and admit a second archiver
> **Summary:** A directory checkpoint handle's `release()` unlinks the lock by path, with no owner identity. Sequence: A=openCheckpoint; A.release(); B=openCheckpoint; A.release() again (B's lock is removed); C=openCheckpoint succeeds while B still holds. Fix: give each lock record a unique owner token. Release and every other removal path serialize through the reclaim guard, re-read the lock, and remove it only on a token match. Preserve fail-safe behaviour and the database lock path. Separately, the C3R #18 race test's lifetime "exactly one GOT" assertion counts valid sequential reacquisitions; correct it with a held-winner barrier.
> **Labels:** `bug`, `P1`, `pts:8`. Acceptance criteria: AC1 to AC8 in `specs/266-stale-checkpoint-lock/spec.md`.

## 3. Acceptance criteria
- **AC1** Each acquisition writes `{pid, host, at, token}` with a fresh `crypto.randomUUID()` token, and the handle keeps it.
- **AC2** Release, open-failure cleanup and creation write-failure cleanup remove the lock only under the shared guard, after a re-read, when the record is still the caller's own. Repeated release is harmless, and a release that met a stuck guard can be retried on the same handle (no one-shot flag).
- **AC3** A stale or repeated release cannot admit a second owner. After the sequence, B's lock is unchanged and C gets `ARCHIVE_LOCKED` (in one process, across processes, and through `runArchiveCycle`).
- **AC4** Reclaim, under the same guard, removes only the exact observed dead-holder record. Live, remote, unknown-host, malformed, non-integer-PID and changed records stay protected. Legacy tokenless dead records are still reclaimable.
- **AC5** A rightful release frees the lock and the next contender acquires. Release resolves `undefined`. A guard that stays busy leaves the lock in place (fail-safe).
- **AC6** (supporting) C3R #18 asserts exclusivity with a held-winner barrier and no overlapping intervals. Post-release reacquisition is tested separately.
- **AC7** Compatibility. Exports, return shapes, error codes and messages, the lock and guard file names, and the database lock path are unchanged. The existing suites pass.
- **AC8** Tests first, with red caused by the defect. A mutation check is done. The focused tests and `npm test` pass, and unrelated failures are triaged.

## 4. Design
New internal module `lib/archive/localLock.js` (imported only by `checkpoint.js`):

- **Pure helpers**
  - `lockRecord({pid, host, at, token})` returns the exact record bytes.
  - `holderOf(text)` returns the parsed record or `null`.
  - `deadLocalHolder(holder)` behaves as today.
  - `ownsRecord(text, owner)` matches `token`, `pid` and `host`.
  - `isOwnPartialRecord(text, intended)` checks that `intended.startsWith(text)`.
- **Guard:** `withGuard(file, work, { waitMs })`.
  - It takes `${file}.reclaim` with `open(…, "wx", 0o600)`.
  - It retries on `EEXIST` with a 5 to 20 ms backoff up to `waitMs` (0 = one attempt). It returns `{ busy: true }` when the guard is not obtained.
  - It runs `work` and always removes the guard it created.
- **Create:** `acquireLocalLock(file)` returns `owner = { token, pid, host }`.
  - It computes `intended` first, then `open(file, "wx")`. If the write or sync fails, it closes the handle in `finally`. It then removes the file under the guard only if `isOwnPartialRecord(reRead, intended)`, and throws `ARCHIVE_CHECKPOINT_INVALID`.
  - On `EEXIST` it reads `observed`. If `observed` is a dead local holder, it calls `reclaim(file, observed)`. Under the guard with `waitMs: 0`: if the lock is absent it returns `true`; if the text equals `observed` and is still a dead holder, it calls `rm` and returns `true`; otherwise it returns `false`.
  - It makes at most 2 attempts, otherwise it throws `ARCHIVE_LOCKED`.
- **Release:** `releaseLocalLock(file, owner, { waitMs: 1000 })`. Under the guard it returns:
  - `"absent"` if the lock is gone,
  - `"released"` after `rm`, when `ownsRecord`,
  - `"not_owner"` otherwise, leaving the lock untouched,
  - `"guard_busy"` if the guard is never obtained, leaving the lock untouched.
- **`checkpoint.js`:** the directory branch of `openCheckpoint` calls `acquireLocalLock`. The handle's `release()` is `await releaseLocalLock(lock, owner)` on every call and resolves `undefined`. There is no one-shot flag, so a `"guard_busy"` release can be retried (Codex review finding). Open-failure cleanup is `await releaseLocalLock(lock, owner)`, then it rethrows. `commit`, the database branch, the pure transitions and all exports are unchanged. The inline `alive`, `deadLocalHolder`, `readHolder`, `reclaimStaleLock` and `acquireLock` move into `localLock.js`.

**Why this is safe.** Every removal of the lock (release, both cleanups, reclaim) happens inside the same exclusive guard, after a re-read and a match. So no remover can act between another remover's check and its `rm`. Only the owner's token matches its own record, and reclaim requires a dead PID together with the exact observed bytes. Creation with `wx` cannot evict anyone.

## 5. Tests (TDD), with the AC map
**Unit: `test/checkpoint-lock-owner-unit.test.js`** (real temporary directory, one process)

| # | Test | AC | Red today because |
| --- | --- | --- | --- |
| U1 | `266 unit (AC3): a stale handle's second release does not remove a later owner's lock` (the five steps) | AC3, AC7 | C acquires |
| U2 | `266 unit (AC2): owner match removes the lock, and owner mismatch (another token, pid or host) leaves it byte-for-byte untouched` | AC2 | module missing (the behaviour is absent) |
| U3 | `266 unit (AC2/AC5): release is idempotent and the next opener acquires after a normal release` | AC2, AC5 | passes alone today; a regression guard |
| U4 | `266 unit (AC1): every acquisition writes a fresh owner token with pid, host and at` | AC1 | no `token` |
| U5 | `266 unit (AC2): a failed open and a failed creation write remove only the creator's own lock` | AC2 | module missing |
| U6 | `266 unit (AC5): release waits for a busy guard, and leaves the lock in place when the guard never clears` | AC5 | release ignores the guard |
| U7 | `266 unit (AC4): reclaim removes a dead legacy record without a token and refuses a record that changed after it was observed` | AC4 | module missing |
| U8 | `266 unit (AC5): a release that met a stuck guard can be retried on the same handle once the guard clears, and removes only its own lock` (Codex review regression) | AC5 | the one-shot flag made the retry a no-op |

**Integration (real processes): `test/checkpoint-lock-owner-integration.test.js`** plus `test/helpers/checkpoint-owner-child.js` (command-file driven)

| # | Test | AC | Red today because |
| --- | --- | --- | --- |
| I1 | `266 integration (AC3/AC5): a stale release from an earlier owner process cannot evict the current owner process, and the next process acquires after the owner releases`. Process A acquires, releases and stays alive. Process B acquires and holds. A releases again. **Process C gets `NO ARCHIVE_LOCKED`**, and B's bytes are unchanged. B releases, and process D gets `GOT`. | AC3, AC5 | C gets `GOT` |
| I2 | `266 integration (AC2/AC4): owner releases racing stale-lock contenders never leave two processes holding` (12 trials: B holds, A does the stale release, 4 synchronized contenders) | AC2, AC3 | a contender gets `GOT` |
| I3 | `266 integration (AC4): live, remote, unknown-host, malformed and non-integer-pid locks are never reclaimed by a real contender process` | AC4 | passes today; a regression guard |

**E2E (public entry): `test/checkpoint-lock-owner-e2e.test.js`.** It calls `runArchiveCycle` with a directory `checkpointDir`, a real SQLite store (`prescriptionStore`, `bindClinic`, synthetic `appendAgentMessage` events), `createMemoryArchive`, a signer and `memoryAlerts`. It copies `policyFor` and `archiveKit` from `test/retention-integration.test.js:28–71`.

| # | Test | AC | Red today because |
| --- | --- | --- | --- |
| E1 | `266 e2e (AC3/AC7): a stale checkpoint handle released during a running archive cycle does not let a concurrent cycle in`. Open and release H. Run A pauses in `hooks.beforeSend`. Release H again. **Run B returns `{status:"failed", code:"ARCHIVE_LOCKED"}`** with one `archive_append_failed` alert and no writer puts. A resumes and returns `ok`. | AC3, AC6, AC7 | B acquires and runs |
| E2 | `266 e2e (AC5/AC7): an archive cycle releases its own lock and a later cycle reacquires and continues from the acknowledged sequence`. A returns `ok` and leaves no lock behind. After new events, C returns `ok` with only the new events, and `readCheckpoint().lastSequence` equals the source sequence. | AC1, AC5, AC7 | passes alone today; a regression guard |

**Supporting: C3R #18 lifetime-`GOT` false positive (AC6)**
- Unit, `test/stale-lock-race-unit.test.js`:
  - `266 unit (AC6): the trial classifier reports overlap only when a holder acquires before the previous holder released`. Uses the recorded sequential schedules, and asserts that the old `holders === 1` rule rejects them.
  - `266 unit (AC6): the release barrier frees the winner only after every loser has returned`.
- Integration: rewrite `C3R #18 integration (real processes, #266 AC6): with the winner held until every loser returns, exactly one of several archivers reclaims a dead archiver's stale lock`. It uses `test/helpers/staleLockRace.js` and `test/helpers/stale-lock-contender-child.js`: ready files, `go`, and a winner held until every loser has exited, asserting `classifyTrial === "one"`. It takes 12 trials × 4 processes.
- Integration: `266 integration (AC6/AC5): after the race winner releases, a fresh archiver process acquires the lock` (`test/stale-lock-race-integration.test.js`).
- Delete `test/helpers/claude-review-lock-child.js`. Only C3R #18 uses it.

In total: 9 unit, 5 integration and 2 e2e new or rewritten tests.

## 6. Full order of work (TDD)
1. **Baseline:** `node --test test/cycle3-claude-review.test.js test/archive-unit.test.js test/retention-integration.test.js test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js | tee …/evidence/baseline.log`. Rerun `node specs/266-stale-checkpoint-lock/evidence/stale-release-repro.mjs` once.
2. **Red, unit:** write U1–U7. Run `node --test test/checkpoint-lock-owner-unit.test.js | tee …/evidence/red.log`. Expect U1, U4 and U6 to fail on behaviour, and U2, U5 and U7 on the missing module.
3. **Red, integration:** write the child helper and I1–I3. Run `node --test test/checkpoint-lock-owner-integration.test.js | tee -a …/red.log`. Expect I1 and I2 to fail because C or a contender gets `GOT`.
4. **Red, e2e:** write E1–E2. Run `node --test test/checkpoint-lock-owner-e2e.test.js | tee -a …/red.log`. Expect E1 to fail because B runs.
5. **Green, step by step:** first the pure helpers in `localLock.js`, then `withGuard` and the exact-bytes reclaim, then `acquireLocalLock` (token, `close` in `finally`, write-failure cleanup), then `releaseLocalLock` and the `checkpoint.js` wiring. Rerun after each step.
6. **Green:** `node --test test/checkpoint-lock-owner-unit.test.js test/checkpoint-lock-owner-integration.test.js test/checkpoint-lock-owner-e2e.test.js | tee …/evidence/green.log`.
7. **Supporting AC6:** red (`node --test test/stale-lock-race-unit.test.js`, which fails on the missing helper), then write the harness, rewrite C3R #18, add the reacquisition test and delete the old child. Green: `node --test test/stale-lock-race-unit.test.js test/stale-lock-race-integration.test.js test/cycle3-claude-review.test.js`.
8. **Mutation check:** make `releaseLocalLock` remove unconditionally. U1, I1, I2 and E1 must fail. Record `…/evidence/mutation.log`, then revert.
9. **Regression:** `node --test test/archive-unit.test.js test/retention-integration.test.js test/retention-review-fixes.test.js test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js test/archive-reader-integration.test.js test/obs01-metrics-integration.test.js`. Then `git diff --exit-code HEAD -- lib/storage scripts server.js`.
10. **Gate:** `git diff --check`, then `npm test` (record the counts and duration). Run PG `npm test` if the round runs PG. Run `npm run test:archive` only if credentials are configured; otherwise record "not run". Triage unrelated failures and record them.
11. **Write `converge.md`**, then the independent Codex review (ownership races, stale identity, unsafe cleanup, guard handling, error compatibility, edge cases). Then commit and open the PR.

## 7. Compatibility and risk
| Area | Effect |
| --- | --- |
| Public API | `openCheckpoint`, `readCheckpoint` and every other export keep their signatures. The handle is still `{ state, commit, release }`, and `release()` still resolves `undefined`. |
| Errors | No new codes or messages. Contention is still `ARCHIVE_LOCKED`. File-system failures are still `ARCHIVE_CHECKPOINT_INVALID`. `runArchiveCycle` still reports `{ status: "failed", code: "ARCHIVE_LOCKED" }` with `archive_append_failed`. |
| Lock format | The record gains `token`, and the file name is unchanged. Older readers parse only `pid` and `host`. Legacy tokenless dead records are still reclaimed. A new build never releases a tokenless record, because it only releases its own token. |
| Guard | Same file name (`.reclaim`). It is now also taken by release and cleanup, so a contender may see the guard briefly busy and get `ARCHIVE_LOCKED`, which is correct because the lock is live. A crash-left guard now also blocks release. The lock stays refused until an operator removes the guard, which is the same fail-safe as today's crash-during-reclaim case. |
| Latency | Release waits up to about 1 s, and only while the guard is contended or stale. |
| Mixed versions | An older build sharing a directory still releases by path. Full protection needs every writer upgraded. Directory journals are single-host, and production archiving uses the database lock. |
| Database lock path | Unchanged (`lib/storage/*Authority.js`, `openDatabaseCheckpoint`). |
| Residual assumptions | One host and one PID namespace per directory journal. PID reuse fails safe. A guard crash needs an operator. |
| Test risk | Synchronisation uses files or promises with no timing sleeps. Polls are bounded at 30 s. Children are killed in `t.after`, and directories are removed after the children exit. Suite cost is about 10 s (C3R #18) plus the new integration tests, about 15 s. |

## 8. Deferred: negative-PID validation (separate follow-up, outside #266)
> **Title:** Lock records with a non-positive PID are classified as dead holders
> **Summary:** `process.kill(-n, 0)` targets a process group and throws `ESRCH`, so `{pid: -99999, host: <this host>}` is reclaimed. No archiver writes such a record. Require `Number.isSafeInteger(pid) && pid > 0` and treat anything else as malformed (protected). It needs its own unit, integration and e2e tests.

Filed as [#267](https://github.com/jbaker7989/VetManagementService/issues/267), labelled `bug`, `P2`, `pts:2`.

## 9. Final verification commands
```sh
node --test test/checkpoint-lock-owner-unit.test.js test/checkpoint-lock-owner-integration.test.js test/checkpoint-lock-owner-e2e.test.js
node --test test/stale-lock-race-unit.test.js test/stale-lock-race-integration.test.js test/cycle3-claude-review.test.js
node --test test/archive-unit.test.js test/retention-integration.test.js test/retention-review-fixes.test.js test/snapshots-archive-db-unit.test.js test/snapshots-archive-db-integration.test.js test/archive-reader-integration.test.js test/obs01-metrics-integration.test.js
git diff --exit-code HEAD -- lib/storage scripts server.js
git diff --check
npm test
npm run test:archive   # only with provider credentials; otherwise record "not run"
```
