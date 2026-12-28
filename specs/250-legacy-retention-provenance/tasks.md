# Tasks for #250

- [x] T1 Reproduce the issue's sequence and the interrupted retention on `r21/plan` (`evidence/repro.log`).
- [x] T2 Write spec, clarify and plan.
- [x] T3 Red unit tests, AC1 and AC3: `#250 unit AC1/AC3` byte equality, mismatch cleanup, no visible partial directory.
- [x] T4 Red integration tests, AC1, AC2 and AC3: changed file, failed retention with committed state (SQLite, PostgreSQL when set), SIGKILL then retry.
- [x] T5 Red end-to-end test, AC1, AC2 and AC3: the migration command killed mid-retention, rerun, ledger against retained copies, value-free stderr.
- [x] T6 Commit the red tests alone (`test: red tests for #250`) with `evidence/red.log`.
- [x] T7 Implement staged retention in `retainLegacySources`.
- [x] T8 Green run (`evidence/green.log`) and targeted gates (`evidence/gates.log`).
- [x] T9 Converge (`converge.md`).
