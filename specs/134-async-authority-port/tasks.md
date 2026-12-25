# Tasks and acceptance mapping

- [x] Read constitution, complete Round 6 plan and issue #134.
- [x] Clarify extra lease consumer scope with coordinator.
- [x] Write spec, plan and contract tests before implementation.
- [x] Record failing-first run.
- [x] Implement async operations and serialized/re-entry-safe transaction lifecycle (AC1–AC3).
- [x] Convert store callers and approved lease consumers without domain changes (AC1, AC5).
- [x] Run contract and required regression suites (AC4–AC5).
- [x] Converge and make one local commit.

| Level | New coverage | Acceptance |
|---|---|---|
| Unit | Isolated transaction-port validation rejects every missing or non-callable operation | AC1, AC4 |
| Integration | Adapter factory contracts: all 35 operations return promises; rollback, mutual exclusion, nesting, idempotency, fencing, both chain heads, catalog state, append-only tables and hooks | AC1–AC4 |
| End-to-end | Store mutation/retry and recovered-owner fencing through normal system entry points | AC1, AC5 |

## Failing-first evidence

Initial tests ran before implementation on Node 24.20.0:

```
node --test --test-timeout=2000 test/storage-contract.test.js
12 tests: 9 passed, 2 failed, 1 cancelled (evidence/red.log).
listRecords must return a promise: actual undefined, expected function.
Nested authority write timed out after 2000 ms (self-deadlock).
Saved transaction handle returned undefined instead of a rejected promise.

node --test --test-timeout=2000 test/async-authority-e2e.test.js
2 tests: 0 passed, 2 failed (evidence/red-system.log).
Delayed request lookup was treated as a row, causing REQUEST_CONFLICT.
Delayed lease lookup was treated as an object, causing an invalid SQLite parameter.

node --test test/async-authority-unit.test.js
1 test file failed: AUTHORITY_TX_METHODS export did not yet exist (evidence/red-unit.log).
```

The initial HTTP assertion required a fixture correction: the shared HTTP helper defaults Host to clinic.test; this local-mode test now supplies its actual loopback Host and Origin. No product HTTP behavior changed.

## Final regression results

- `npm test -- --test-concurrency=4`: 976 total, 975 passed, 0 failed, 1 existing TODO; all 18 new tests included.
- `npm run test:eval -- --replay`: 36/36; capture and safety both 100%.
- `npm run test:eval -- --suite rx --replay`: 24/24; all metrics passed.
- `npm run test:archive`: 16/16.
- No UI change, so the worker plan does not require browser tests; coordinator owns the full Docker rehearsal.

The default-concurrency full run exposed existing timing assumptions under load above 360: a 600 ms delivery lease expired before the early contender ran, and delayed archive contenders acquired a 300 ms lock sequentially. Both tests passed on focused rerun, followed by the complete green four-file-concurrency run. No assertions were changed for those failures.
