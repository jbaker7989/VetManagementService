# Convergence #36

All four acceptance criteria are met.

1. **AC1:** No timer or elapsed-time assertion decides the result now.
   - `hold-new` prints "held" and keeps the lock until it reads "release" on stdin, or stdin closes, so a dead parent cannot leave it hanging.
   - The parent waits for the complete "held" line (`waitForLine`), and only then opens.
2. **AC2:** The behaviour is still proven, through two real boundaries.
   - **Real child process and SQLite:** the open is pending while the lock is held and finishes only after the release. It lists the legacy patients and runs `storage.migrate` once.
   - **Real `node server.js`:** readiness is 503 while the lock is held and 200 after the release, with no storage failure logged.
3. **AC3:** The loop passed 50 of 50 runs under parallel load (see tasks.md).
4. **AC4:** No production code changed. `lib/storage/sqliteAuthority.js` already retries the WAL switch asynchronously within `BUSY_TIMEOUT_MS`.

**Deviation:** `test/cycle1-review.test.js` gets one extra import line for the shared helper, in addition to the test body. Nothing else in that file changed.

## Validation (Node 24.20.0)

| Check | Result |
| --- | --- |
| `npm test -- --test-concurrency=2` | 1021 tests: 1020 passed, 0 failed, 0 cancelled, 0 skipped, 1 todo (the existing #131 placeholder); 59.6 s |
| `npm run test:eval -- --replay` | 36 cases; capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | 24 cases passed; all Rx metrics 100% |
| `npm run test:archive` | 16/16 passed |
| Targeted #36 tests | 6/6 passed |
| Stability loop | 50/50 passed |
| `git diff --check` | Clean |

**Not run:**
- `test:docker`: not required for #36.
- Browser tests: none were touched.

**Data and safety:**
- All fixtures are synthetic and temporary.
- No `.env` files or clinic memory JSON were read.
- No routes, env vars, workflows, GitHub settings or issues were changed.
