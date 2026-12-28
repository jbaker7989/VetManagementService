# Spec #267: Non-positive-PID checkpoint lock records can be reclaimed as stale

**Issue:** [#267](https://github.com/jbaker7989/VetManagementService/issues/267) (P2, 2 points) · **Round:** 22 · **Base:** `r22/plan` (8aeeea2)
**Area:** `lib/archive/localLock.js` (`deadLocalHolder`): the DIRECTORY checkpoint lock only. Database-backed locks are out of scope.

## Problem (proven)
`deadLocalHolder` accepted any integer PID. `process.kill(pid, 0)` with a negative PID addresses a process group, and a
missing group throws `ESRCH`. So a same-host record `{"pid":-999999,...}` looked dead and was reclaimed (unlinked), and a
contender acquired the lock. The reproduction on the base is in `evidence/nonpositive-pid-repro.log`.

Found while reproducing: `alive()` treated **every** probe error except `EPERM` as dead. A PID beyond `pid_t`, such as
`2^31` or `2^53 + 2`, makes `process.kill` throw `ERR_INVALID_ARG_TYPE`, so those records were reclaimed too (same log).
`-1` and `0` were protected only by accident, because the probe of "every process" or "own group" succeeds.

## Acceptance criteria (verbatim from the issue)
- **AC1.** Lock records with `pid <= 0` are treated as malformed and are never reclaimed.
- **AC2.** A dead, valid, positive same-host PID remains reclaimable.
- **AC3.** Live, remote, unknown-host, malformed, and non-positive PID records remain byte-for-byte unchanged and contenders receive `ARCHIVE_LOCKED`.
- **AC4.** Add at least three automated tests: unit, real-filesystem integration with a child contender, and end-to-end through the public checkpoint/archive path.
- **AC5.** Complete Spec Kit `spec.md`, `plan.md`, `tasks.md`, clarify/checklist/analysis artifacts; use red-first TDD and run focused and repository test gates.
- **AC6.** Preserve existing public APIs and error codes.

## Requirements
- **FR1.** A PID is valid only when it is a positive safe integer (`Number.isSafeInteger(pid) && pid > 0`). Records with any other PID are malformed and never reclaimed (AC1, AC3).
- **FR2.** A valid same-host holder is stale only when the liveness probe reports `ESRCH`. Any other probe failure proves nothing, so the holder counts as alive and the lock stays (AC3; covers out-of-range PIDs).
- **FR3.** A dead valid positive same-host holder is reclaimed through the unchanged #266 guarded `reclaimStaleLock` (AC2).
- **FR4.** No change to exports, return shapes, error codes (`ARCHIVE_LOCKED`, `ARCHIVE_CHECKPOINT_INVALID`) or the lock record format (AC6).

## Out of scope
The database lock (`authority.acquireLock`), #266's owner-safe release and reclaim guard, and PID reuse after a holder dies, which is inherent to PID-based staleness.
