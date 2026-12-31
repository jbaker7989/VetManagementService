# #256 Tasks

- [x] Compare issue AC1–AC3 with the candidate and historical behavior, then record contract decisions and cross-artifact coverage.
- [x] Replay historical crash red at `3d5faf9` with tests from `da5398a`; retain behavior-level assertions.
- [x] Add unit `recovery matches the durable job, agent, event and run` (AC1, AC3).
- [x] Add SQLite and PostgreSQL regressions `a rejected proposal append preserves the stored row for recovery`, `losing acknowledgement of the proposal insert still adopts the committed row` and `after the success audit commits, a failed job update recovers even if staff already approved` (AC1–AC3). Strengthen the existing crash and no-draft control assertions.
- [x] Exercise both ordinary background workers in `the normal worker recovers a stored proposal before the original worker resumes` (AC1, AC3).
- [x] Run candidate red with tests only and save checkpoints `61db5f42` and `e99379fa` (AC1–AC3).
- [x] Repair proposal recording and job recovery, then run identical tests and the plan's focused regressions (AC1–AC3).
- [x] Record [converge](converge.md), [red](evidence/red.log), [green](evidence/green.log), and [focused regression evidence](evidence/refactor.log) (AC1–AC3).
