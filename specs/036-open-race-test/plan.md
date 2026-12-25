# Implementation plan

1. **Find the race.** Read the test and `hold-new` in `test/helpers/review-child.js`. The race is the fixed 600 ms hold combined with the `>= 300 ms` elapsed-time assertion (see spec). Production `configure()` in `lib/storage/sqliteAuthority.js` already retries the WAL switch asynchronously within `BUSY_TIMEOUT_MS`, so the parent's event loop stays free while it waits, and no production change is needed.
2. **Add a test-only signal helper,** `test/helpers/child-signal.js`:
   - `waitForLine(stream, expected, { timeoutMs })` resolves on the first complete matching line, even when it arrives split across chunks. It rejects, quoting what was read, on end or after the bound.
   - `isPending(promise, ms)` reports whether a promise is still unsettled.
3. **Make the child wait for "release".** `hold-new` keeps its lock until it reads "release" on stdin, or stdin ends. If the parent dies, the pipe closes, so the child cannot hang.
4. **Rewrite the one test.** Wait for "held", start the open, assert it is pending while the lock is held, then release. Assert the open finished after the release, then the patients and the single `storage.migrate`. Cleanup is one ordered `t.after` (node:test runs hooks first in, first out): release, close the store, remove files.
5. **New tests** in `test/open-race.test.js`:
   - Unit: `waitForLine` and `isPending`.
   - Integration: a real child process holds the lock past the old 600 ms until it is released, and exits 0.
   - E2E: real `node server.js` started on the volume while the lock is held. `/readyz` is 503 while held, becomes 200 after the release, no storage failure is logged, and the import ran once.
6. **Evidence:**
   - Failing-first output.
   - A deterministic reproduction of the old failure: a 350 ms injected parent delay makes the old test fail.
   - The new test passes even with 2.35 s of injected delay.
   - A 50-run loop under load.
   - All required suites.

**Files:** `test/cycle1-review.test.js` (the one test, plus one import line), `test/helpers/review-child.js` (`hold-new` only), and new files: `test/helpers/child-signal.js`, `test/open-race.test.js`, `specs/036-open-race-test/*`.

**Checklist and analyze:**
- AC1 maps to steps 2 to 4, AC2 to step 4 plus the e2e, AC3 to step 6, and AC4 to step 1.
- Only synthetic temporary data is used.
- No routes, env vars, workflows or production files are touched.
