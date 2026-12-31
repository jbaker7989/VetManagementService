# CI failure analysis: Dependabot PRs #331–#339

Date: 2026-12-31

## Scope

This report records the failures from the refreshed CI runs after updating PRs #331–#339 to the current `main`. Each PR runs the same audit, deterministic evaluation, full test, and Docker gates. Shared application and test infrastructure failures therefore affect otherwise unrelated dependency updates.

## Findings

| PR | Dependency change | Refreshed result | Failure detail | Resolution |
|---|---|---|---|---|
| #331 | `docker/setup-buildx-action` 3 → 4 | Test failed; other gates passed | One #342 PostgreSQL integration case received SQLSTATE 57P01 (`terminating connection due to administrator command`). The same failure reproduced in PR #348's full test run. | Fixed the #342 fixture's owner pool teardown. It now ignores late connection errors only after `pool.end()` begins, which is when `DROP DATABASE ... WITH (FORCE)` may end an idle closing backend. Active-pool errors still throw. Focused PostgreSQL #342 tests pass locally. |
| #332 | `actions/create-github-app-token` 1 → 3 | Fresh test run failed; other gates passed | The MCP integration test's “1 ms before TTL” check occasionally observed an already-expired proposal. The test mocked timers and `Date` after constructing the approval gate, but the gate had captured the original real `Date.now` function. | Injected a mutable test clock into the gate before proposal creation and advanced it with the mocked expiry timer. This removes elapsed wall-clock time from the boundary assertion. `node --test test/mcp-approval.test.js` passes all 32 tests locally. A new full CI run is still required. |
| #333 | `actions/github-script` 7 → 9 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #334 | `docker/login-action` 3 → 4 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #335 | `@aws-sdk/client-s3` 3.1189.0 → 3.1197.0 | Test failed; other gates passed | The SQLite expiry recovery end-to-end test could not install its injected audit trigger because another short transaction held a database write lock (`database is locked`). | Added `PRAGMA busy_timeout = 5000` to the SQLite test fault helper and a focused regression test that holds a write lock while the helper installs its trigger. The existing expiry recovery end-to-end test passes locally with the fix. |
| #336 | `@earendil-works/pi-coding-agent` 1.11.0 → 1.12.0 | Test failed; other gates passed | The advisory regression test required the old semver residual `7.8.5`, even though the updated lock resolves `7.8.6`. The same run also reported a #277 concurrent drain test failure (`nginx did not activate the requested pool`; lock ownership changed). | Updated the residual check to use both the pi package's exact pin and the resolved lockfile version. Added unit coverage for residual removal. The #277 failure did not reproduce in five consecutive local targeted runs; fresh CI will determine whether a separate fix is needed. |
| #337 | `tsx` 4.23.12 → 4.23.16 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #338 | `@types/node` 26.4.0 → 26.6.12 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |
| #339 | `typescript` 7.0.2 → 7.1.2 | All four gates passed | No refreshed failure. | Ready for merge when its branch is current and required checks remain green. |

## Shared fixes already merged

PR #347 made the dependency security guard accept compatible version updates while retaining direct-dependency inventory, package manifest/lock synchronization, registry integrity, and installed version checks. It also made the HA-06 previous-release test install the previous release's own dependency tree when it differs from the candidate tree. PR #346 removed a timing-sensitive assertion from the eval interruption test. Both shared changes passed their required CI gates before merge.

## #342 teardown race

The repeated 57P01 was caused by the #342 test fixture itself. `pg.Pool.end()` can resolve before its idle backend has fully exited. The fixture then force-drops its disposable database; PostgreSQL can terminate that backend and `pg` emits an asynchronous pool `error`. Because the owner pool had no error listener, Node treated the expected teardown event as an uncaught failure in the current test. The fixture now ignores pool errors only after shutdown has begun. Errors on a live owner pool still fail immediately. A regression test covers both cases.

## Verification and remaining merge gate

Local targeted verification after the fixes:

- `node --test test/dependency-security.test.js test/audit-fault-helper.test.js`: 7 passed.
- `node --test test/approval-expiry-recovery-e2e.test.js`: passed.
- `node --test test/drain-lock-integration.test.js`: 3 passed in five consecutive reruns.
- PostgreSQL 16 `node --test test/remediation-342-integration.test.js test/remediation-342-e2e.test.js`: 4 passed after the teardown fix.
- `node --test test/remediation-342-fixture.test.js test/audit-fault-helper.test.js test/dependency-security.test.js`: 8 passed.
- `node --test test/mcp-approval.test.js`: 32 passed after replacing the TTL boundary test's captured real clock with an injected controlled clock.
- `git diff --check`: passed.

The focused local runs do not replace the full CI gate. Merge a PR only after its latest head has successful `audit`, `eval`, `test`, and `docker` checks. Rebase/update and rerun any PR whose required checks become stale after an earlier merge. The #342 teardown fix passed a full CI run on PR #348. The new #332 clock fix needs its own full CI run before merge.
