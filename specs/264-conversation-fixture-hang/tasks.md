# Tasks #264

- [x] T1 Reproduce the after-hook ordering and hang mechanism, and record `evidence/after-hook-order.log` (AC1).
- [x] T2 Seam commit: extract the fixture verbatim and add the controlled stall to the provider and env (AC2).
- [x] T3 Red tests (AC1, AC2, AC3):
  - unit `test/fixture-phases.test.js`, covering the deadline, diagnostic, sanitization, cancellation and bounded reverse cleanup;
  - integration `test/conversation-viewer-fixture.test.js`, covering the actual fixture with a stalled `/authorize`, the phase named in the error, the request aborted, ports refused, directories removed, Chrome never launched, and a stalled `store.close()` that still releases the rest;
  - e2e `test/conversation-viewer-fixture-e2e.test.js`, where the normal browser entry point exits in bounded time, names `phase "sign-in"` and leaves no temporary directories.
  Record `evidence/red.log`.
- [x] T4 Implement `fixturePhases.js`, thread the signal through `call()` and `signIn()`, and rework the fixture (AC1).
- [x] T5 Green: run the focused tests, the real-Chrome success path, the consumers of the touched helpers, the audit gate and `git diff --check`. Record `evidence/green.log`, the analysis and converge (AC1, AC2, AC3).
- [x] T6 (Codex finding) Truncated response: run the red `call()`, fixture and unit tests (`evidence/red-truncated.log`), fix `call()` close handling and `FIXTURE_PHASE_FAILED`, then run green (`evidence/green-truncated.log`) (AC1, AC2).
- [x] T7 (integration finding) Reproduce under CPU load (`evidence/load-repro.log`), run the red tests with slowed ordinary setup (`evidence/red-stall-deadline.log`), implement readiness-triggered stall deadlines, per-resource cleanup bounds, late release and harness-limit messages, then run green 5 of 5 under load (`evidence/green-stall-deadline.log`) (AC1, AC2).
