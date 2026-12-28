# Spec #277: Concurrent rolling-deploy drain commands can drain every replica

**Issue:** [#277](https://github.com/jbaker7989/VetManagementService/issues/277) (P2, 1 point) · **Round:** 23 · **Base:** `r23/plan` (a8b3a3e)
**Area:** `scripts/rolling-deploy.js` (the rollout lock in `main()`), its tests, and the rolling-deploy section of `docs/devops/production-runbook.md`.

## Problem (proven)
The issue says two `drain` commands run at the same moment could both pass the ready-peer check and empty the pool.
On the base this does **not** reproduce. Since #181, `main()` runs an atomic `mkdir /var/lib/vet-routing/roll.lock` in the
proxy before every action. In the reproduction (`evidence/drain-lock-repro.log`), two concurrent CLI drains of `app1`
and `app2` leave exactly one drained, and `app1` keeps serving. A scratch copy with the lock removed shows the race is
real without it: both commands pass the survivor check and their pool writes conflict. The same holds in the real Docker
replica stack (the red e2e run: one drain won, the other was refused).

The defects that **are** proven:
1. **Unclear refusal (AC1, "clear message").** The losing command printed
   `Acquire rollout lock (check for an active rollout or stale lock) failed`. That is the same text as any `docker exec`
   failure, and it names no holder or start time, so the operator can't tell a running rollout from a stale lock.
2. **Anonymous stale lock.** A command killed with SIGKILL leaves an empty `roll.lock`, and every later command gets the
   same generic message. Nothing records which command held the lock or since when.
3. **Release masking.** A failed `rmdir` in `finally` replaced the command's own error. A release can't tell its own lock
   from one someone else took after a manual clear.
4. **No test** runs two commands at once (AC2).

## Acceptance criteria (verbatim from the issue)
- **AC1.** concurrent `drain`, `roll`, `add` or `rollback` commands against one project are refused with a clear message, by a lock taken in the proxy or the database.
- **AC2.** a test runs two drains at once, and exactly one goes ahead.

## Requirements
- **FR1.** The lock stays an atomic `mkdir` in the proxy's routing volume, taken after the proxy lookup and before any other proxy or Compose command, for all four actions (AC1).
- **FR2.** The holder writes `roll.lock/holder` as one line of JSON: `command`, `host`, `pid`, `since` (UTC ISO time) and a random `token`. It holds no secrets or environment values (AC1).
- **FR3.** A command that finds the lock held changes nothing and fails with `Another rollout command holds the lock (<command> on <host>, pid <pid>, since <time>); wait for it to finish, or follow the runbook's stale-lock steps for /var/lib/vet-routing/roll.lock`. A missing record reads `holder not recorded`. A malformed or unexpected record reads `holder record unreadable` and is never echoed (AC1).
- **FR4.** The lock is released on success and on failure. Release removes it only when the record still matches this command's own. Otherwise it leaves the lock and says so. A failed release never hides the command's own error. It's reported on stderr with the stale-lock pointer (AC1).
- **FR5.** The runbook documents the refusal, why an interrupted command leaves the lock, and the stale-lock steps, next to #181's rolling-deploy section.
- **FR6.** Tests run two drains at once at the unit-adjacent, CLI and Docker-stack levels, and exactly one goes ahead (AC2).

## Out of scope
A `--break-lock` command (optional in the plan; not built, see `clarify.md`), releasing the lock on SIGINT or SIGTERM,
and the database lock alternative.
