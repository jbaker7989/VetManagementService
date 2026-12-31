# CI failure analysis: Dependabot PRs #331–#339

Date: 2026-12-31

## Scope

This report records the failures from the refreshed CI runs after updating PRs #331–#339 to the current `main`. Each PR runs the same audit, deterministic evaluation, full test, and Docker gates. Shared application and test infrastructure failures therefore affect otherwise unrelated dependency updates.

## Findings

| PR | Dependency change | Refreshed result | Failure detail | Resolution |
|---|---|---|---|---|
| #331 | `docker/setup-buildx-action` 3 → 4 | Test failed; other gates passed | One #342 PostgreSQL integration case received SQLSTATE 57P01 (`terminating connection due to administrator command`). The same failure reproduced in PR #348's full test run. | Fixed the #342 fixture's owner pool teardown. It now ignores late connection errors only after `pool.end()` begins, which is when `DROP DATABASE ... WITH (FORCE)` may end an idle closing backend. Active-pool errors still throw. Focused PostgreSQL #342 tests pass locally. |
| #332 | `actions/create-github-app-token` 1 → 3 | Test failed on the first fix run; refreshed PR #349 is running | The approval expiry test mocked timers after creating its gate, but the gate retained the real `Date.now` reference. Real request time could therefore consume the fake 100 ms TTL. | PR #349 injects a mutable clock into the gate and advances it with the fake timer. Its focused test file passes locally (32 tests). The first full run also found the separate HA-03 assertion issue described below; PR #349 is now refreshed with that fix and needs green full CI. |
| #333 | `actions/github-script` 7 → 9 | All four gates pass on fix PR #350 | The #277 concurrent-drain test launched both CLI processes at once, but did not guarantee they reached the atomic lock acquisition together. CI reproduced an overlap around pool activation and lock release. | PR #350 added a test-only rendezvous immediately before both processes execute the real `mkdir` lock acquisition. The integration file passed locally six times; PR #350's full audit, eval, test, and Docker gates passed and it is merged. |
| #334 | `docker/login-action` 3 → 4 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #335 | `@aws-sdk/client-s3` 3.1189.0 → 3.1197.0 | All four gates now pass | The earlier SQLite expiry recovery end-to-end run could not install its injected audit trigger because another short transaction held a database write lock (`database is locked`). | PR #348 added `PRAGMA busy_timeout = 5000` to the SQLite test fault helper and a focused regression test. The refreshed full test gate now passes. |
| #336 | `@earendil-works/pi-coding-agent` 1.11.0 → 1.12.0 | All four gates now pass | The advisory regression test required the old semver residual `7.8.5`, even though the updated lock resolves `7.8.6`. Its earlier full test run also reported the #277 concurrent drain failure. | PR #348 fixed the advisory check against the resolved lockfile version. PR #350 makes the lock contention test deterministic; #336's latest refreshed checks pass. |
| #337 | `tsx` 4.23.12 → 4.23.16 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #338 | `@types/node` 26.4.0 → 26.6.12 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #339 | `typescript` 7.0.2 → 7.1.2 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |

## Shared fixes already merged

PR #347 made the dependency security guard accept compatible version updates while retaining direct-dependency inventory, package manifest/lock synchronization, registry integrity, and installed version checks. It also made the HA-06 previous-release test install the previous release's own dependency tree when it differs from the candidate tree. PR #346 removed a timing-sensitive assertion from the eval interruption test. Both shared changes passed their required CI gates before merge.

## #342 teardown race

The repeated 57P01 was caused by the #342 test fixture itself. `pg.Pool.end()` can resolve before its idle backend has fully exited. The fixture then force-drops its disposable database; PostgreSQL can terminate that backend and `pg` emits an asynchronous pool `error`. Because the owner pool had no error listener, Node treated the expected teardown event as an uncaught failure in the current test. The fixture now ignores pool errors only after shutdown has begun. Errors on a live owner pool still fail immediately. A regression test covers both cases.

## HA-03 snapshot retention assertion

The #349 full suite exposed a mismatch in `test/ha03-scheduled-work-e2e.test.js`: 17 successful scheduled events but 16 persisted snapshot rows. A successful event can be a valid no-op when that replica already has the current state; the event records `metadata.recordCount: 0` and has no target snapshot id. The retention test incorrectly counted that no-op as a persisted snapshot. The assertion now compares retained rows only with successful scheduled events whose `recordCount` is 1, and verifies the event count is either 0 or 1. This preserves the intended invariant: every written scheduled snapshot inside the age window survives.

## Verification and remaining merge gate

Local targeted verification after the fixes:

- `node --test test/dependency-security.test.js test/audit-fault-helper.test.js`: 7 passed.
- `node --test test/approval-expiry-recovery-e2e.test.js`: passed.
- `node --test test/drain-lock-integration.test.js`: 3 passed in five consecutive reruns.
- PostgreSQL 16 `node --test test/remediation-342-integration.test.js test/remediation-342-e2e.test.js`: 4 passed after the teardown fix.
- `node --test test/remediation-342-fixture.test.js test/audit-fault-helper.test.js test/dependency-security.test.js`: 8 passed.
- `node --test test/mcp-approval.test.js`: 32 passed after replacing the TTL boundary test's captured real clock with an injected controlled clock.
- `git diff --check`: passed.

The focused local runs do not replace the full CI gate. Merge a PR only after its latest head has successful `audit`, `eval`, `test`, and `docker` checks. PRs #348 and #350 are merged after all four gates passed. PR #349 now includes the #350 HA-03 correction and is running a fresh full suite. Refresh the affected Dependabot branches after #349 merges, and require green checks on their latest heads before merging them.
