# Plan #267

## Design
In `lib/archive/localLock.js`:
- add the internal `validPid(pid)`, which is `Number.isSafeInteger(pid) && pid > 0`;
- replace `alive()` with `provablyDead(pid)`. It is true only when `process.kill(pid, 0)` throws `ESRCH`. Before, every failure except `EPERM` counted as dead;
- `deadLocalHolder = holder && holder.host === os.hostname() && validPid(holder.pid) && provablyDead(holder.pid)`.

Both callers, the pre-check in `acquireLocalLock` and the guarded re-check in `reclaimStaleLock`, pick this up unchanged. #266's guard, owner tokens and release are untouched. The function has no new export, so the public API is unchanged.

## Tests (red first)
| Level | File | What |
| --- | --- | --- |
| Unit | `test/nonpositive-pid-lock-unit.test.js` | `deadLocalHolder` for -999999, -1, 0, -0, 1.5, NaN, Infinity, a string, 2^53+2, 2^31, 1e21, null and missing; a dead PID from an exited child; a live PID; remote and no-host records; non-object holders; and the guarded `reclaimStaleLock` leaving non-positive or out-of-range records byte-for-byte |
| Integration | `test/nonpositive-pid-lock-integration.test.js` | a real directory and a real child contender (`test/helpers/checkpointOwner.js`): -999999, -1, 0, a tokened -999999 and 2^31 each give `NO ARCHIVE_LOCKED` with the bytes unchanged; a dead positive PID gives `GOT`, the lock holds the contender's own record, then it releases |
| E2E | `test/nonpositive-pid-lock-e2e.test.js` | `openCheckpoint` and `runArchiveCycle` with a planted -999999 or 0 lock give `ARCHIVE_LOCKED` with nothing sent, the lock unchanged and an alert; a planted dead positive PID lock lets the cycle archive through the last sequence and release |

## Gates
The new files, the existing lock and archive tests (the importers of `lib/archive/{checkpoint,localLock,delivery}.js`), `node scripts/audit-gate.js` and `git diff --check r22/plan...HEAD`. There is no PostgreSQL container: the DB lock path is out of scope. The validator runs the full suites.
