# Checklist #267

## Specification
- [x] The defect is reproduced on the base through the public checkpoint API with a real child (`evidence/nonpositive-pid-repro.log`).
- [x] The ACs are copied verbatim with IDs, and each maps to unit, integration and e2e tests (tasks.md).
- [x] The related out-of-range PID defect (`ERR_INVALID_ARG_TYPE` read as dead) is documented and covered.
- [x] Scope: directory lock only; #266's guard and release are unchanged; DB lock out of scope.

## Implementation gate
- [x] Red was recorded first and fails because of the defect (the contender acquires; `deadLocalHolder` is true for -999999).
- [x] Green on the new files; the existing lock and archive tests pass (`evidence/gates.log`).
- [x] Mutation checks recorded and reverted (`evidence/mutation.log`).
- [x] No public export, return shape, error code or record format changed. No behaviour-digest inputs touched.
- [x] The tests use no sleeps for synchronisation. Children are killed in `t.after`, and temporary directories are removed.
- [x] Audit gate and `git diff --check` are clean.
- [ ] Full repository suites: the round 22 validator runs these.
