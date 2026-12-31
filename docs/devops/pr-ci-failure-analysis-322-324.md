# PR CI failure analysis: #322 and #324

**Status:** Root cause fixed and merged in PR #323.

**Review date:** 2026-12-31

## Summary

PRs #322 and #324 each had a failed `test` job in the HA-06 previous-release end-to-end test. The failure was a PostgreSQL connection-pool teardown race in the compatibility-check harness. It was not a failure of the production storage path, and the PostgreSQL constraint and permission errors elsewhere in the logs were expected negative-test output.

PR #323 fixed the race in `scripts/compat-release-check.js` through a dedicated pool wrapper and added regression tests. PR #323's latest CI run passes all four required jobs: `audit`, `docker`, `eval`, and `test`.

## Failed runs

| PR | Failed Actions run | Failed step | Test result |
|---|---|---|---|
| [#322](https://github.com/jbaker7989/VetManagementService/pull/322) | [52335375307](https://github.com/jbaker7989/VetManagementService/actions/runs/52335375307) | `Run full suite with storage completeness guard` | 2,124 passed, 1 failed, 1 skipped. `test/ha06-previous-release-e2e.test.js` failed its expected-error validation. |
| [#324](https://github.com/jbaker7989/VetManagementService/pull/324) | [52349691147](https://github.com/jbaker7989/VetManagementService/actions/runs/52349691147) | `Run full suite with storage completeness guard` | Same HA-06 end-to-end test failed. The child process reported PostgreSQL fatal error `57P01` during teardown. |

For both runs, `audit`, `docker`, and deterministic `eval` passed. The live evaluation steps were skipped. The red checks were therefore isolated to the full test job.

## Root cause

The HA-06 test invokes `scripts/compat-previous-release.sh` against disposable PostgreSQL databases. It checks that a deliberately incompatible previous-release/schema pairing is rejected with `SCHEMA_APP_VERSION_UNSUPPORTED`.

The compatibility script closed its `pg.Pool` instances and then ran `DROP DATABASE ... WITH (FORCE)`. `pool.end()` can resolve before PostgreSQL has finished shutting down an idle backend. The forced database drop could then terminate that backend and `pg-pool` emitted a late `57P01` (`terminating connection due to administrator command`) error. The compatibility script did not have a handler for that pool event, so Node treated it as an unhandled error and the child process failed with teardown output instead of the expected compatibility error. The test's `assert.rejects` validator consequently returned false.

This is why the same test failed in both PRs: both runs exposed the same ordering gap between client-pool close completion and server-side backend termination. The PostgreSQL `ERROR` lines for deliberate permission, uniqueness, and immutability checks were not the cause.

## Fix already merged

[PR #323](https://github.com/jbaker7989/VetManagementService/pull/323) merged as `87026260be40c646cbefa0ab0714e3fc517d3035` and added `scripts/compat-release-pool.js`. The wrapper applies a strict rule:

- Ignore PostgreSQL code `57P01` only after that pool has entered its closing state.
- Continue to surface `57P01` from an active pool.
- Continue to surface every other pool error, including unrelated shutdown errors.

All pools created by the compatibility check use the wrapper. This keeps the exception local to disposable compatibility-check teardown and does not weaken runtime database error handling.

## Regression coverage

PR #323 added `test/compat-release-pool.test.js` coverage for:

1. Ignoring `57P01` after shutdown begins.
2. Surfacing `57P01` while the pool remains active.
3. Surfacing an unrelated error during shutdown.
4. Exercising a real PostgreSQL force-drop after pool close when `VET_PG_TEST_URL` is configured.

The full HA-06 end-to-end test also runs the compatibility CLI through legacy, compatible expansion, and deliberately incompatible schema paths. Its failed negative-path assertion now completes successfully with the pool teardown handled.

## Verification

PR #323's latest Actions run, [52391739454](https://github.com/jbaker7989/VetManagementService/actions/runs/52391739454), passed:

| Job | Result |
|---|---|
| `audit` | Pass |
| `docker` | Pass |
| `eval` | Pass |
| `test` | Pass |

This confirms the merged fix and regression suite are green. The historical runs for #322 and #324 remain recorded as failed runs in GitHub; merging #323 does not rewrite those records. The fix is present on `main`, so future runs use the guarded teardown behavior.

## Additional failure found while validating this report

The first CI run for this report branch, [52979473151](https://github.com/jbaker7989/VetManagementService/actions/runs/52979473151), exposed a separate #251 test flake. The test asserted that pre-warmed workers had to meet a fixed wall-clock speed ratio. Under this runner's load, the measured warm median was 145 ms and the on-demand median was 243 ms, so the assertion requiring warm time to be at most half of on-demand time failed. The replay results were otherwise unchanged; elapsed time was an unreliable proxy for whether the worker was pre-warmed.

The test now observes worker fork order directly. `test/helpers/eval-worker-fork-trace.mjs` records how many cases completed when each worker was forked. The integration and end-to-end assertions verify that spares start before their assigned cases, that the cold path forks only after prior cases finish, and that both paths produce the same scored report. This checks the behavior under test without depending on machine timing. The focused suite passes all 8 tests with `node --test test/eval-worker-pool.test.js`.

After this change, PR #346's fresh run [52981565871](https://github.com/jbaker7989/VetManagementService/actions/runs/52981565871) passed `audit`, `docker`, `eval`, and `test`. The live model evaluation steps were skipped; the deterministic evaluation checks passed.

## Prevention

- Keep the `57P01` suppression conditional on both the exact PostgreSQL code and `pool.ending`; do not broaden it to all pool errors or active pools.
- Retain unit coverage for active-pool errors and unrelated teardown errors so the exception cannot silently hide real connection failures.
- Keep the real PostgreSQL force-drop regression and HA-06 CLI end-to-end coverage in CI.
- Assert worker pre-warming through fork and case ordering, not a fixed elapsed-time ratio that changes with runner contention.
- For future database cleanup code, treat pool closure and server-side session termination as separate lifecycle events; make teardown idempotent and install narrow pool error handling before force-dropping disposable databases.
- Use the full CI check set as the completion gate. Do not mark a change complete while any required check is red, even when the failing assertions appear unrelated to production code.
