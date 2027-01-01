# Give the CI test job time to finish

[Issue #360](https://github.com/jbaker7989/VetManagementService/issues/360)

The CI test job must return a result for the full PostgreSQL storage guard and previous-release compatibility check. The former 15-minute cap cancelled the test job on [PR #357](https://github.com/jbaker7989/VetManagementService/pull/357) before the job could finish.

- **AC1.** Set a finite job timeout based on measured CI duration, including runner and PostgreSQL setup, dependency installation, the storage guard, and compatibility.
- **AC2.** Report a deadline overrun distinctly from a passing check or a failed assertion. Keep any nonzero result visible and fail the step.
- **AC3.** Add a unit test of the timeout contract and an integration check of the workflow configuration. Exercise the workflow commands and verify the hosted job on the final PR #357 head.
- **AC4.** Obtain a fresh successful test job for PR #357 with PostgreSQL enabled and zero required skips.

The change is scoped to `jobs.test`, its regression tests, and these story artifacts.
