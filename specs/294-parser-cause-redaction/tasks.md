# Tasks for #294

- [x] T1 Reproduce on `r24/plan`: the canary is in `err.cause.message` and `util.inspect(err)` for patients, visits and change logs (`evidence/repro.log`).
- [x] T2 Write spec, clarify and plan.
- [x] T3 Prep commit: export `parseCollection` and `parseChanges` unchanged (941f9d0).
- [x] T4 Red unit tests, AC1 and AC2.
- [x] T5 Red integration tests, AC1 and AC2.
- [x] T6 Red end-to-end tests, AC1 and AC2.
- [x] T7 Commit the red tests alone (`test: red tests for #294`, c811509) with `evidence/red.log`.
- [x] T8 Drop the causes and keep a numeric position in `legacyInvalid`, `parseCollection` and `parseChanges`.
- [x] T9 Green run (`evidence/green.log`) and targeted gates (`evidence/gates.log`).
- [x] T10 Converge (`converge.md`).
