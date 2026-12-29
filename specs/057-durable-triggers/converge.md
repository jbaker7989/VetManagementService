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

## Follow-up: bugs #256, #257, #258 (and the #58 interaction)

The [Round 1 #256 converge report](../256-proposal-recovery/converge.md) records candidate verification and the repair for the success-audit/job-write gap described below.

| Bug | Acceptance criteria | Result | Evidence (tests) |
| --- | --- | --- | --- |
| #256 recovery could duplicate a proposal after an event-write crash | Adopt the durable proposal; never a second one for the same event, agent and run; red-first integration test with the crash injected between persistence and event recording; unit and worker-entry E2E; a genuinely new attempt still allowed | Met. `recoverDraft` records the missing proposal event for the stored row through the same idempotent append (request id = proposal id) and writes it back, so the draft is adopted and decidable. There is no model call, one proposal event and one draft, for a crash both before the event and after the event but before the row update. A worker that died before storing anything still drafts once. | integration (SQLite, PostgreSQL) "…before its proposal event is recorded…" (with a veterinarian approval of the recovered draft), "…before marking its row recorded…", "…dies before its draft is stored…"; E2E "(#256) … recovered by the server's worker"; unit `attemptRequestId` (idempotency key) |
| #257 abandoned attempt could lose its audit | Never advance past an attempt without its durable audit; safe retry or fail closed without duplicate proposals or stranding unrelated jobs; unit, real-store integration, worker-entry E2E with an injected failure and recovery | Met. Every attempt's `agent.job` event is written before the job's next state, with request id `attemptRequestId(job, attempt)`. On failure the job is released still running with `owedAudit` and the claim's attempt given back; the next claim, after 15 s, writes it first and does nothing else for that job until it is durable. A lost acknowledgement returns the stored event, so there is never a second one. Other jobs keep running. The owed audit carries the state the job was moving to (`drafted`, `skipped`, or `retry` with its backoff), so finishing it never calls the model. | unit `releasedPatch`/claim; integration "…abandoned attempt cannot be audited…", "…failed attempt whose audit cannot be written… lost acknowledgement…"; E2E "(#257) … unrelated jobs still run…" |
| #258 Re-run was delayed by a retry backoff | Re-run makes the agent/visit eligible promptly and supersedes the previous pending draft; idempotent under duplicate clicks; does not bypass the switch; unit, real-store integration, HTTP E2E (deferred-to-immediate, duplicate click, disabled agent) | Met. `rerunPatch` makes a queued (backoff) or deferred job due at once. Attempts are kept, so the bound of three holds; a deferred job still waits for a provider; the source digest is dropped so it runs on the record as it is now. Each request is audited (`agent.job_requested`). Duplicate clicks return the same job and yield one draft. A switched-off agent's Re-run is refused with 409 before anything changes. Drafting supersedes the earlier pending draft as before. | unit `rerunPatch`; integration "…re-run makes a job… due at once (AC3)" (backoff and deferral, duplicate request); E2E "Re-run while a failed draft waits out its backoff", "(#258) duplicate Re-run clicks… switched-off agent…" |
| #58 interaction | Preserve a pending proposal when a switch changes | A draft stored before its agent was switched off is adopted (`drafted`) and stays pending and decidable, never cancelled. Switching off still stops work that has not produced a draft (existing test unchanged). | integration "…stored draft is adopted and kept pending when its agent is switched off…" |

### Follow-up verification

- **Red first:** `evidence/red-followup.log` runs `lib/` and `public/` at `3d5faf9` in a temporary detached worktree, with this follow-up's test files copied in, under `VET_PG_TEST_URL=<ephemeral postgres:16.15>`. Command: `node --test test/ma15-recovery.test.js test/ma15-durable-triggers.test.js test/ma15-durable-triggers-e2e.test.js`. Result: 38 tests, 19 passed (the original tests, using the shared fixtures moved to `test/helpers/ma15.js`) and 19 failed, every new test, for the intended reason:
  - the unit functions do not exist;
  - a second model call is made;
  - the job moves on without its audit;
  - "the staff request is due now" is false and the E2E tests time out waiting for the draft;
  - the stored draft is skipped when the agent is off.
- **Fixture change:** with audit-first ordering, the earlier crash fixture (`crashAfterDraft`) must also fail A's attempt audit to model "died before finishing the attempt". Otherwise A's success audit is durable before its job write fails. The tests' expectations are unchanged.
- **Focused green:** the same three files with `VET_PG_TEST_URL` gave 38 passed, 0 failed (6 E2E, 12 SQLite and 12 PostgreSQL integration, 8 unit).
- **Full suites** (`evidence/followup/`):
  - `npm test` (SQLite, load average about 78–138): 1757 tests, 1701 passed, 0 failed, 0 cancelled, 56 skipped (PostgreSQL-only).
  - `VET_PG_TEST_URL=<ephemeral> npm test`: 1848 tests, 1848 passed, 0 failed, 0 cancelled.
- The follow-up changed no `public/` files, so the browser results above still apply. `git diff --check` is clean, and no credentials appear in any log.

## Risks and follow-ups

- While an attempt's audit cannot be written, its job waits (retrying every 15 s) rather than running. This is deliberate (fail closed). An extended audit-storage outage pauses that job's drafts, though not other jobs that can write their audits.
- If a success audit is durable but the job's write fails, the job is later retried, and the next attempt supersedes the stored draft. There is still one pending draft, plus one extra model call. This is a storage failure inside a single transition window.
- An adopted draft's success audit carries the recovery claim's attempt number (for example 2, or 4 when the third attempt's worker died).
- A Re-run of a job older than 24 hours queues a new job; the old one is closed as too old by the worker.
- Timing and full-suite evidence came from a heavily loaded shared host. CI on the integrated PR is the authoritative gate.

## Completion

Ready for coordinator review and integration. Issues #57, #256, #257 and #258 stay open until the integrated PR's CI is green.
