# Checklist #266

## Specification quality (planning)
- [x] The defect is reproduced through the public API with an exact sequence (`evidence/stale-release-repro.log`), and the root cause is stated: path-based release with no owner identity.
- [x] The spec does **not** claim a stale-reclamation overlap. The C3R #18 double `GOT` is documented as a valid sequential reacquisition (`evidence/sequential-observation.log`, `evidence/barrier-trials.log`).
- [x] The design covers every lock removal: release, open-failure cleanup, creation write-failure cleanup and reclaim. All of them go through one guard with a re-read and an owner or exact-record match.
- [x] The fail-safe posture is preserved: malformed, remote, live or changed records and a busy guard all stay refused.
- [x] The database lock path is unchanged and confirmed to be a separate primitive.
- [x] Each AC (AC1 to AC8) maps to unit, integration and e2e tests in the tasks.md test map.
- [x] At least 3 new distinct tests are planned: 9 unit, 5 integration (one of them the C3R #18 rewrite) and 2 e2e.
- [x] Negative-PID validation is deferred as a separate follow-up, outside #266.
- [x] Clarifications are resolved (clarify.md). The open coordinator decisions are listed in analysis.md §5.

## Implementation gate (to tick at implementation time)
- [x] Red recorded first. T2.1, T3.1, T3.2 and T4.1 fail because of the defect (C or B acquires), not only because a module is missing.
- [x] Green on the focused files. Mutation check recorded and reverted.
- [x] Public exports, return shapes, error codes and messages of `lib/archive/checkpoint.js` unchanged. `lib/storage/`, `scripts/` and `server.js` untouched.
- [x] No sleeps used as synchronisation in the tests. Polls are bounded. Children are killed in `t.after`, and directories are removed after the children exit.
- [x] `npm test` recorded with counts and duration. Unrelated failures are triaged, not counted as passes.
- [x] `converge.md` written.
- [ ] Independent Codex review recorded and addressed (pending: coordinator).
