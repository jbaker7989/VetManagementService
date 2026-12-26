# Converge: #217 Deterministic approval expiry regression

**Base:** origin/main 57f4870. **Change:** test only. `lib/` and `server.js` are untouched. **Node:** v24.20.0. **Host:** Darwin arm64, 10 cores, shared with other round-12 workers (load average 50 to 96 during the trials).

## AC-to-test results
| AC | Test (level) | Result |
| --- | --- | --- |
| AC1 / I1 | unit (AC1) ×3 in `test/durable-state-expiry-unit.test.js` (unit); stalls and `expirePending` in the integration and e2e tests; red.log R1 to R3 | pass, 3/3; red reproduced |
| AC2 / I2 | `integration (SQLite\|PostgreSQL): two processes cannot both settle one proposal; expiry is recorded once by the sweep` (integration) | pass on both |
| AC2, AC4 / I2, I4 | `e2e (SQLite\|PostgreSQL): HTTP approval on two replicas settles once, and the swept proposal expires once, under controlled ordering` (e2e) | pass on both |
| AC3 / I3 | 200 consecutive trials per authority (below) | SQLite 200/200, PostgreSQL 200/200 |
| AC4 / I4 | Audit table in plan.md. The only vulnerable sleep (80 ms against a 50 ms TTL, 1.6×) was removed. The other waits are events or injected clocks. | met |

## AC3 trials (`evidence/trials.log`)
Resources: 10 `node -e 'for (;;) {}'` busy loops (one per core) for the whole run, `--test-concurrency=8`, and one fresh `node --test` process per trial. Each test makes its own temp directory, or its own PostgreSQL schema and roles on the shared throwaway PostgreSQL 16 service. Each trial runs the integration and e2e test for its authority (2 tests per trial). The runner keeps the first failure in `evidence/first-failure-<label>.log`, and none occurred. It exits nonzero if any trial fails.

```sh
VET_PG_TEST_URL=<pg-url> specs/217-deterministic-approval-expiry/evidence/trials.sh sqlite 200 10 --test-concurrency=8 --test-timeout=60000 --test-name-pattern='\(SQLite\)' test/durable-state-integration.test.js test/durable-state-expiry-e2e.test.js
# label=sqlite trials=200 pass=200 fail=0 first_failure=none busy_loops=10 seconds=643
VET_PG_TEST_URL=<pg-url> specs/217-deterministic-approval-expiry/evidence/trials.sh postgresql 200 10 --test-concurrency=8 --test-timeout=60000 --test-name-pattern='\(PostgreSQL\)' test/durable-state-integration.test.js test/durable-state-expiry-e2e.test.js
# label=postgresql trials=200 pass=200 fail=0 first_failure=none busy_loops=10 seconds=586
```

The baseline for the unmodified old test on the same loaded host was 16 passes and 4 failures in 20 sequential runs (`--test-name-pattern='two processes cannot both settle'`). A 200-run baseline was started and then stopped at the coordinator's direction (optional). Controlled red: red.log R1 (forced 60 ms block, `b.reject` returns false), R2 (sweep finds 0 without the 80 ms sleep) and R3 (the new tests fail on both authorities under the old 50 ms TTL or the old real-clock durable state).

## Verification
- `node --test test/durable-state-*.test.js`: 18/18 with PostgreSQL; 15 pass and 3 PostgreSQL skips without it (`evidence/green.log`).
- `VET_PG_TEST_URL=<pg-url> npm test`: 1568 tests, 1568 pass, 0 fail, 0 skipped.
- `git diff --check`: clean. The temporary `test/zz-red217-*` copies used for red were deleted and are not committed.

## Unresolved and concerns
- None blocking. The issue's "likely cause" (gate timer against sleep) was incomplete. The dominant cause was the durable state running on the real host clock while the gate used the injected clock (spec.md, Root cause).
- SQLite sweeps take turns rather than racing, as in the original test, because of the synchronous `node:sqlite` file lock in one thread. PostgreSQL covers the concurrent sweep.
