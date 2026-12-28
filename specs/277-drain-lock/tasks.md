# Tasks #277

- [x] T1. Reproduce on `r23/plan`: `evidence/drain-lock-repro.mjs` and `.log`. The lock serialises the commands (one of two concurrent drains is refused), but the refusal is the generic `Acquire rollout lock (...) failed` and a SIGKILLed holder leaves an anonymous empty lock. The counterfactual without the lock shows both drains passing the survivor check.
- [x] T2. Unit tests (AC1): `test/drain-lock-unit.test.js`. 4 in the red commit; 2 added with the fix (record validation, runbook).
- [x] T3. Integration tests (AC1, AC2): `test/drain-lock-integration.test.js`, 3, with the shared fake `test/helpers/fake-rollout-docker.js`.
- [x] T4. E2E test (AC1, AC2): `test/docker/277-drain-lock.docker.test.js`, 1, on the real replica Compose stack.
- [x] T5. Red commit `test: red tests for #277` with `evidence/red.log` (7 of 7 unit and integration tests fail, plus the e2e on the message).
- [x] T6. Fix in `scripts/rolling-deploy.js`: holder record, explicit acquire and release states, owner-checked release, no masking.
- [x] T7. Runbook stale-lock steps in `docs/devops/production-runbook.md`.
- [x] T8. Green: `evidence/green.log` (9 of 9, plus the e2e 1 of 1).
- [x] T9. Targeted gates: `evidence/gates.log`.
- [x] T10. Converge.

## AC to test map
| AC | Unit | Integration | E2E |
| --- | --- | --- | --- |
| AC1 | lock first and last for all 4 actions; released on failure, no masking; held lock gives the exact message and no action; record has no secrets and a foreign lock is kept; malformed records not echoed; runbook steps | 4 mixed commands serialised, each refusal names the winner; SIGKILLed holder named, runbook steps clear it | the refused drain gets the message naming the winning drain, through the real proxy and BusyBox `sh` |
| AC2 | | two concurrent CLI drains: exactly one drains, the pool keeps a running replica, the lock is released | two concurrent drains on the Docker stack: exactly one drains, the survivor stays in the pool and serves `/routed/readyz`, no lock left |
