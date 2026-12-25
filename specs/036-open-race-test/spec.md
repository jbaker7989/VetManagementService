# #36 Deterministic "opening while another process creates the database" test

Issue: https://github.com/jbaker7989/VetManagementService/issues/36
Plan: `docs/product/02-planning-and-alignment/plan-dev-round-8.md`, story #36. Shared contracts K1 to K4 are not touched by this story.

## Problem

`test/cycle1-review.test.js`, "review #15 integration: opening while another process is creating the database waits instead of failing", fails now and then in a full `npm test` run.

The child helper (`test/helpers/review-child.js hold-new`) held its lock for a fixed 600 ms, counted from when it printed "held". The parent then asserted that its own open took at least 300 ms. If the host delayed the parent by more than about 300 ms between "held" and the start of its open, most of the hold had already passed, and the assertion "the open waited for the other process's lock" failed. The test measured scheduling, not behaviour.

## Acceptance criteria

- AC1: The race is found and replaced by explicit signals. The child reports "held" once it has the lock, and keeps the lock until the parent sends "release" on stdin (or stdin closes). No fixed sleep or elapsed-time assertion decides the result.
- AC2: The behaviour stays covered. An open started while another process is creating the database waits and then succeeds: it is still pending while the lock is held, it finishes only after the release, the legacy patients are listed, and the legacy import (`storage.migrate`) runs exactly once.
- AC3: The test passes 50 consecutive runs under parallel load (the rest of the suite running at `--test-concurrency=4` at the same time). The loop command and results are in `tasks.md`.
- AC4: No production code changes. The race is in the test, not in `lib/`.

## Clarify

- **Bounds.** Bounds that only turn a broken child into a failure (a 30 s line wait) are allowed. They never decide a passing outcome.
- **Pending checks.** "Still pending after N ms" is used only while the test itself holds the lock. The promise cannot settle in that window on any host, so the check does not depend on load.
- **Production budget.** The production open still gives up after `BUSY_TIMEOUT_MS` (5 s). The tests release well inside that budget, and the budget is not changed.
