# Tasks for #307

- [x] T1 Reproduce on `r30/plan` and record the result in `evidence/reproduction.log`.
- [x] T2 Clarify the bounds, directory failures and cross-file checks. Map the verbatim acceptance criteria to the plan and tests.
- [x] T3 Add unit tests for order, output bounds, exact single-failure output and immediate directory refusal (AC1, AC2).
- [x] T4 Add loader integration tests for two malformed files and multiple cross-file errors (AC1, AC2).
- [x] T5 Add startup tests for the HTTP and MCP entry points with the same two malformed files (AC1, AC2).
- [x] T6 Run the tests against the plan-base loader and commit the tests with `evidence/red.log`.
- [x] T7 Implement failure collection and per-line logging (AC1, AC2).
- [x] T8 Record the green and gate results. Reconcile the delivered behavior with the specification in `converge.md`.
