# Convergence: #57 MA-15 durable event triggers and on-demand re-run

## Acceptance review

| AC | Result | Evidence (tests) |
| --- | --- | --- |
| AC1 jobs commit with the change, idempotent per (event, agent) | Met. `jobKey(eventId, trigger, agent)` keys every event job; `commitChangeIn` skips an existing row in the same serialized write transaction. A real rollback after the job rows were written leaves none; the same request sent to both processes at once commits once. | unit `jobKey`; integration (SQLite, PostgreSQL) "one job per (event, agent)"; e2e "closing a visit and booking a follow-up" |
| AC2 leased worker, tagged proposal, crash recovered without a duplicate | Met. Proposals carry `agent`, `event` and the job id. A worker that takes over a dead worker's job adopts its stored, decidable draft (no model call, no second proposal), including on the last attempt. Two processes never hold one job. | unit `claimJob`; integration "two processes…", "last attempt…", "dies before its draft is stored"; e2e drafts tagged in `/api/actions` |
| AC3 Re-run supersedes that agent's pending draft | Met. "Re-run <agent> draft" for each enabled agent; the earlier draft gets a `cancelled` terminal; other agents' drafts are untouched; one waiting re-run per (agent, visit); switched-off agent: no button, API 409. | integration "re-run supersedes…"; e2e Re-run; browser buttons |
| AC4 backoff 1 and 5 min, 3 attempts, "draft failed — re-run", every attempt audited | Met. `failurePatch` is the single decision; `agent.job` audit for attempts 1..3 with `agentEvent`; an attempt whose worker died is audited `lease_expired`; the visit panel heading and status show "draft failed — re-run" without being opened. | unit `failurePatch`, `runText`; integration "failures back off…"; e2e failing agent; browser panel |
| AC5 disabled agent's events recorded, not run | Met. Rows `skipped`/`agent_off`, model never called; UI "not run — switched off". | integration "switched-off agent"; e2e `bill-draft` skipped and 409 |

## Verification

- **Red first** (base `82cb302`, new test files only): `evidence/red.log` shows 17 tests, 0 passed, 17 failed. Failures: `jobKey is not a function`, no `abandonedAttempt`, `Bill: failed` text, a second model call on recovery, untagged drafts and audits. The two E2E tests first timed out because of a harness clock bug in the test (the job clock started behind the commit clock, and moving the shared clock expired staff sessions). The harness was fixed to give the job runner its own clock, and the recorded run fails on the intended assertions. `evidence/red-last-attempt.log` shows 2 failures (`failed` instead of `drafted`) with the cap checked before adoption. `evidence/red-browser.log` shows 1 failure ("seen without opening the panel") with the base `public/` files.
- **Focused green:** `evidence/recheck.log` shows `VET_PG_TEST_URL=<ephemeral> node --test test/ma15-durable-triggers.test.js test/ma15-durable-triggers-e2e.test.js test/cycle3-claude-review.test.js test/eval-replay.test.js` with 32 passed and 0 failed. That covers all 19 new tests (unit, both adapters, E2E).
- **Full suite, SQLite:** `evidence/npm-test.log` shows `npm test` with 1738 tests: 1686 passed, 1 failed, 1 cancelled, 50 skipped (the PostgreSQL-only tests).
  - The failure is OBS-01 "hanging clinic binding check is bounded" (timing).
  - The cancellation is the eval CLI golden replay, which hit its 180 s timeout.
  - The host load average was about 125–185 from parallel round-17 workers. Both files pass unchanged on their own: `evidence/timing-recheck.log`, 8 passed, 0 failed, 1 skipped.
  - An earlier full run also hit the C3R #18 archive-lock timing test, which passes on its own in recheck.log.
- **Full suite, PostgreSQL 16.15** (throwaway `postgres:16` container): `evidence/npm-test-postgres.log` shows `VET_PG_TEST_URL=<ephemeral> npm test` with 1829 tests: 1828 passed, 0 failed, 1 cancelled (the same eval replay timeout, which passes alone).
- **Browser:** the full suite, run in parallel (`browser.log`, 27 passed, 37 failed) and serially (`browser-serial.log`, 25 passed, 39 failed), failed only with headless Chrome launch errors (`Command failed`, killed, 0 assertion failures) under that host load. This is the #243 flake, not this change. `evidence/browser-focused.log` shows the new #57 browser test plus the provider-banner and stale-proposal tests (both render `agents.js` or the review card): 5 passed, 0 failed. The new browser test also passed on the first green run.
- `git diff --check`: clean. PostgreSQL credentials were redacted from every log.

## Crash and race edges checked

These are concurrent duplicate requests across two processes, rollback after the job insert, two workers competing, death during the model call, death after the draft was stored, death on the last attempt, and an old worker resuming after takeover (fenced by the claim token). The edges listed in plan.md are covered by the integration tests on both adapters.

## Scope and deviations

No new dependency, route, environment variable or migration. The new audit metadata enum is `agentEvent`. Old job rows (random ids) and old proposals (no event) stay readable and display without an event. The browser test was added for confidence; full browser coverage of the draft screens remains #166.

## Risks and follow-ups

- Adoption depends on the draft's proposal event having been durably recorded. If a worker dies between `onRecorded` and the row update, its draft is not decidable, so it is cancelled and drafted again: one extra model call, still one pending draft.
- An abandoned-attempt audit that fails to write is swallowed, as the existing failure audits are. The job still proceeds, so in that rare storage-failure case the attempt goes unaudited.
- The success audit for an adopted draft reports the recovery claim's attempt number, which is 4 when the third attempt died.
- A re-run while the agent's job is waiting out its backoff returns that waiting job; it does not make it due immediately.
- Switching an agent off does not cancel a draft that is already pending (unchanged; #58 owns switch semantics).
- Browser and full-suite timing evidence was gathered on a heavily loaded shared host. CI on the integrated PR is the authoritative gate.

## Completion

Ready for coordinator review and integration. The issue stays open, per instructions.
