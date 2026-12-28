# Tasks #267

- [x] T1. Reproduce on `r22/plan`: `evidence/nonpositive-pid-repro.mjs` and `.log`. pid -999999, 2^31 and 2^53+2 are reclaimed; -1 and 0 are refused by accident.
- [x] T2. Unit tests (AC1, AC2, AC3): `test/nonpositive-pid-lock-unit.test.js`, 3 tests.
- [x] T3. Integration tests with a real child contender (AC1, AC2, AC3, AC6): `test/nonpositive-pid-lock-integration.test.js`, 2 tests.
- [x] T4. E2E tests through `openCheckpoint` and `runArchiveCycle` (AC1, AC2, AC3, AC6): `test/nonpositive-pid-lock-e2e.test.js`, 2 tests.
- [x] T5. Red commit `test: red tests for #267` with `evidence/red.log` (4 of 7 fail for the defect).
- [x] T6. Fix `deadLocalHolder` (`validPid` plus `provablyDead`) in `lib/archive/localLock.js`.
- [x] T7. Green: `evidence/green.log` (7 of 7). Mutations: `evidence/mutation.log` (dropping `pid > 0` gives 4 red; restoring the old `!== EPERM` rule gives 3 red).
- [x] T8. Targeted gates: `evidence/gates.log`.
- [x] T9. Checklist, analysis and converge.

## AC to test map
| AC | Unit | Integration | E2E |
| --- | --- | --- | --- |
| AC1 | malformed PIDs never dead; guarded reclaim refuses | non-positive locks give ARCHIVE_LOCKED | planted -999999 or 0 gives ARCHIVE_LOCKED |
| AC2 | exited child's PID is dead | dead positive PID reclaimed, contender GOT | cycle reclaims the dead PID lock and archives |
| AC3 | live, remote, no-host, non-object, malformed; bytes unchanged | bytes unchanged, ARCHIVE_LOCKED, no guard left | bytes unchanged, nothing sent |
| AC4 | 3 tests | 2 tests | 2 tests |
| AC5 | the Spec Kit artifacts in this folder; red, then green evidence | | |
| AC6 | no export, return or record format change | `NO ARCHIVE_LOCKED` code preserved | `run.code === "ARCHIVE_LOCKED"`; `openCheckpoint` rejects with the same code |
