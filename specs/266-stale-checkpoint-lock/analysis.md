# Analyze #266

## 1. Consistency check (spec, plan, tasks, issue)
- Each AC (AC1 to AC8) has unit, integration and e2e entries in the tasks.md test map.
- Every file the plan names appears in a task (T2 to T11), and no task touches `lib/storage/`, `scripts/` or `server.js`.
- The issue's original criteria map as follows:
  - O1 (exactly one winner): AC6 and AC3.
  - O2 (no unlinking a newer owner's lock): AC2, AC3 and AC4. This is the proven defect, which is in release, not reclaim.
  - O3 (protected holders): AC4.
  - O4 (release, then reacquire): AC5.
  - O5 (compatibility): AC7.
  - O6 to O8 (tests and process): AC8.
- The issue *summary* attributes the defect to stale-lock **reclamation**. The evidence places it in **release**. The proposed issue text in the detailed plan §2 corrects this, and the coordinator applies it.
- The plan document's path matches the issue's "Detailed development plan" link.

## 2. Lock removal paths at base 5f91340, and the defect
The lock file is `L = <dir>/<clinic>.lock`.

| Remover | Today | Guarded? | Ownership check? |
| --- | --- | --- | --- |
| `release()` | `rm(L, { force: true })` | no | **none (defect)** |
| open-failure cleanup in `openCheckpoint` | `rm(L, { force: true })` | no | none (it removes the creator's own lock today only because it runs right after creation) |
| creation write failure | none: the lock is left behind, empty, and the handle is not closed | n/a | n/a (it leaves a lock that is refused forever) |
| reclaim | `rm(L)` after re-reading a dead local holder | yes (`.reclaim`) | any dead holder (not the exact record observed) |

**The defect.** `release()` removes whatever file is at L. The record `{pid, host, at}` has no per-acquisition identity, so a handle cannot tell its own lock from a later one. Five-step reproduction (`evidence/stale-release-repro.log`): A acquires; A releases; B acquires; A releases again, and **B's lock is removed**; C acquires **while B still holds**. Because removal is by path, this works across processes too (T3.1).

**Reachability.** The three product callers each release once in `finally`, so a normal archive run does not trigger it today. Any double release, a retry wrapper, or a late release from an earlier handle breaks exclusivity silently. It is a defect in the public checkpoint-handle contract.

**Reclamation is not the defect.** Under the guard, reclaim re-reads and removes only a dead holder. Planning measured 300/300 single-owner held-winner trials and 0 overlaps across 31 double-`GOT` trials of the old C3R #18 design. The C3R #18 failure is a false positive: its lifetime "exactly one GOT" assertion counts valid sequential reacquisitions after the 300 ms release.

## 3. The fix, checked against each path
- **Release:** under the guard, re-read L and remove it only on a `token`, `pid` and `host` match. Repeated release on a handle is harmless, and a release that met a stuck guard can be retried. Result: steps 4 and 5 leave B in place, and C gets `ARCHIVE_LOCKED`.
- **Open-failure cleanup:** the same owned release.
- **Creation write failure:** close the handle in `finally`. Under the guard, remove L only if its text is a prefix of our unique intended bytes. That is safe because, between our `wx` and the guard, only guard-holding removers can touch L, and none of them removes an empty or malformed record.
- **Reclaim:** under the same guard, remove L only if the re-read text equals the observed text and is still a dead local holder.
- **Creation (`wx`):** unguarded. It succeeds only when L is absent, so it cannot evict an owner.

With every remover inside one exclusive guard and acting only after a re-read and match, no remover can delete a record between another remover's check and its own removal. No remover deletes a live owner's record, because only that owner's token matches and dead-holder reclaim requires a dead PID.

**Residual (unchanged) assumptions:**
- A single host and PID namespace for a directory journal.
- PID reuse fails safe (the holder looks alive).
- A crash-left `.reclaim` keeps the lock refused until an operator clears it.

## 4. Deferred edge: negative PID (separate follow-up, outside #266)
`Number.isInteger(-99999)` is true and `process.kill(-99999, 0)` throws `ESRCH`, because it addresses a process group. A corrupt or hand-made record with a negative PID is therefore classified as a dead holder and reclaimed. No archiver writes such a record, so no live owner is affected. The follow-up requires `pid > 0` and treats any other value as malformed (protected). It is filed as [#267](https://github.com/jbaker7989/VetManagementService/issues/267), labelled `bug`, `P2`, `pts:2`.

## 5. Coordinator decisions recorded
- The corrected #266 title, body and acceptance criteria in the detailed plan are applied to GitHub. Labels are `bug`, `P1`, `pts:8`.
- The release guard wait is bounded at 1 s. A stuck guard leaves the lock in place without throwing a new error; the same handle can retry once the guard clears. Throwing from `release()` would replace callers' actual archive result in `finally`.
- The negative-PID follow-up is filed as #267.
