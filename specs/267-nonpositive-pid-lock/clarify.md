# Clarify #267

1. **Is `-1`/`0` actually reclaimed today?** No. Their probes succeed, so they read as alive. They are still non-positive, so AC1 requires them to be malformed by rule, not by luck. The tests cover both.
2. **Do out-of-range positive PIDs count as "dead, valid, positive" (AC2)?** No. A value beyond the platform's `pid_t` names no process, and Node rejects it (`ERR_INVALID_ARG_TYPE`). Resolution: only `ESRCH` proves death (FR2), so such records stay protected (AC3, "malformed"). This is the fail-safe reading, and the validator's "PID beyond the platform maximum" probe expects it.
3. **Upper bound check by number instead?** No. `pid_t` width is platform-specific. Trusting only `ESRCH` is portable and needs no constant.
4. **Records from older versions with no host?** Already protected (`host !== os.hostname()`). The unit test keeps this covered.
5. **Other PID consumers?** `ownsRecord` compares `pid` with the owner's own `process.pid`, which is always valid. `acquireLocalLock` and `reclaimStaleLock` both go through `deadLocalHolder`. No other `process.kill` exists in `lib/` or `scripts/`.
6. **PostgreSQL needed?** No. The database location never reaches `localLock.js`.
