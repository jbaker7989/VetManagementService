# Tasks: #292 (AC3)

- [x] T1 Prove the limitation on `r24/plan` (`evidence/reproduction.log`).
- [x] T2 Red: `test/eval-windows-limitation.test.js` (unit, integration, end-to-end), committed alone; `evidence/red.log`.
- [x] T3 Extract `replayProcessGroup` (no behaviour change) and write the comment above `runReplay`. AC3, R1, R4.
- [x] T4 Comment beside the CLI's signal handlers in `scripts/eval.js`. AC3, R3.
- [x] T5 "Platform notes (#292)" in `docs/devops/eval-suite.md`. AC3, R2.
- [x] T6 Green: `evidence/green.log`; targeted gates in `evidence/gates.log`.
- [x] T7 `converge.md`.

| Test | Level | AC |
| --- | --- | --- |
| `292 unit (AC3): runReplay uses a process group on POSIX and only the CLI's PID on win32, and says so above runReplay` | Unit | AC3 |
| `292 integration (AC3): on win32 runReplay kills the CLI and removes its tmpDir, but a forked worker survives, as documented` | Integration | AC3 |
| `292 end-to-end (AC3): a CLI-only hard kill of the real eval replay leaves the documented leftovers, and the eval-suite doc says what to do` | End-to-end | AC3 |
