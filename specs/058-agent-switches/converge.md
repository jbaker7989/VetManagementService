# Converge: #58 MA-16 per-clinic switches and kill switch

**Base:** `main` 82cb302 (round-17 plan). **Branch:** `r17/58-agent-switches`. **Node:** v24.20.0. **PostgreSQL:** throwaway `postgres:16` (16.15) container on a random local port. **Chrome:** 159.0.8154.113.

## AC results
| AC | Evidence | Result |
| --- | --- | --- |
| I1 / AC1 | Unit: state parsing, change validation. Integration: authenticated admin `PUT /api/agents/:id` over OIDC + SQLite; refusals (non-admin 403, bad state/reason/legacy body 400, clinic and rx agent 404) change nothing; audit rows carry actor, `agentState`, `previousState`, `switchReason`. Browser: admin state and reason selects send `{ state, reason }`. | Met |
| I2 / AC2 | Unit: `switchPatch`, `enqueueStatus`, held never claimed. Integration: off cancels queued work in the switch transaction (count audited); paused holds queued work and new events, on resumes; in-flight run finishes with `disabledAgent: "off"` and note "from a disabled agent"; a claimed-not-started job returns to held with its attempt given back; two processes over one authority on SQLite **and PostgreSQL 16**. E2E: pause → held, resume → draft, off → skipped, all through HTTP and the background worker. | Met |
| I3 / AC3 | Unit: strict parsing, precedence matrix. Integration: kill switch overrides an `on` clinic setting for events (`skipped`/`kill_switch`), re-runs (409) and the agent list (`state: off`, `cause: kill_switch`). E2E: a process started with `VET_AGENTS_KILL_SWITCH=true` has no agent runner and no Rx agent; `yes` stops startup. | Met |
| I4 / AC4 | Unit: 409 body. Integration: off, paused and killed all return 409 `{ error: "agent disabled", code: "agent_disabled", agentId, state }`; on returns 202. Browser: run buttons only for `on` agents, none under the kill switch; the queue title reads "Automatic · Visit summary draft · from a disabled agent". | Met |

## Admission paths verified
1. Record events in `store.commitChangeIn` (same transaction as the switch read): integration "off cancels…", "kill switch…", two-process test.
2. Staff re-run `POST /api/visits/:id/agent-runs` → `agentJobs.request`: integration "every disabled state returns 409", E2E.
3. Worker claim and `process()` (start check, in-flight completion, retry path): integration "paused while claimed…", "in-flight…", unit "held never claimed".
4. Rx (`rxAgentEnabled`, `rx.enablement` reason `kill switch`): E2E process start.
Tenant isolation: integration test with two clinic stores (`north`, `south`): a south admin cannot switch north (the audit binding check rolls the transaction back), and north's switch leaves south's state, jobs and audit log untouched.

## Commands and counts
- Red (`evidence/red.log`), unchanged code at 3bc4e31: 10 node tests, 0 pass, 10 fail (unit file fails at import of `lib/agents/switches.js`; the rest on missing `setAgentState`, the old 409 text, missing states); browser 2 tests, 0 pass, 2 fail. The two-process adapter test, added during implementation, run against 3bc4e31: SQLite and PostgreSQL both fail (`first.setAgentState is not a function`).
- Green targeted with PostgreSQL (`evidence/green.log`): 70 tests, 70 pass (new MA-16 files plus the updated #168, HA-09 and clock-skew tests).
- `npm test` without PostgreSQL: 1736 tests, 1692 pass, 0 fail, 43 skipped, 1 cancelled (`test/eval-replay.test.js` golden replay at its 180 s timeout; same on unmodified `main` 82cb302 run alone, tracked as #251).
- `VET_PG_TEST_URL=<pg> npm test`: 1829 tests, 1826 pass, 2 fail, 1 cancelled. Failures: `test/cycle2-lease.test.js` (C2L SIGKILL) and `test/cycle3-claude-review.test.js` (C3R stale lock), neither touching agent code; rerun alone with PostgreSQL: 15/15 pass. Cancelled: #251 as above.
- Browser, UI-touching files (`agent-switches`, `stale-proposal`, `provider-banner`, `prescriber-approval`), sequential: 9 tests, 9 pass.
- Full browser suite on this shared host (load average 115–256 from other workers): concurrency 4 gave 20/65 pass and concurrency 1 gave 36/65. Every failure was the Chrome `execFile` timeout (`killed: true`) in files this change doesn't touch. That is the launch flake tracked by #243, so it needs a rerun on a quiet host or in CI.
- `git diff --check`: clean.

## Changes to #168 behaviour (intentional)
- `PUT /api/agents/:id` takes `{ state, reason }`; `{ enabled }` is refused (no reason). `store.setAgentSwitch` is replaced by `setAgentState`.
- An answer still being written when the agent is switched off is no longer discarded: it is parked and marked (I2). The #168 test was updated accordingly.
- The 409 text for a switched-off agent is now `agent disabled` with a code.

## Risks and follow-ups
- The kill switch is environment-only and read at startup; changing it needs a restart (documented).
- A switch moves at most 10,000 open jobs of one agent per transaction (the adapters' list page limit); far above any real queue.
- A held job is still subject to the 24-hour stale rule, so a long pause discards old work on resume (documented).
- rx-recommendation keeps its eval-gated MA-07 enablement as its per-clinic switch; it is covered by the kill switch only (clarify Q2).

## Validator finding #259: E2E temp-memory teardown race
- **Cause:** `test/helpers/agentSwitches.js` registered its teardown (`temp.close()`, which deletes the temp directory) before `test/ma16-switches-e2e.test.js` registered `worker.stop()`. node:test runs after-hooks in registration order, so the directory was removed while the background agent worker could still be writing to it (`ENOTEMPTY`). The server and the store weren't involved: the only remaining producer was the test-started worker.
- **Fix:** the fixture now owns its workers (`f.startWorker()`). Its single teardown stops and awaits every worker, then cancels approvals, closes the HTTP apps, and only then closes the store and deletes the directory. No retry is added to cleanup. The e2e test uses `f.startWorker()`.
- **Regression:** `test/ma16-switches-teardown.test.js` holds the model call open on a gate so the worker is mid-job when teardown starts, then asserts the order is model returned → worker stopped → store closed, the directory is gone, and no storage error occurred.
- **Red** (`evidence/teardown-red.log`): on 37eb127 the regression fails (`f.startWorker is not a function`). A copy that uses the e2e test's old pattern reproduces the race: the order was `store-closed, model-returned, worker-stopped`.
- **Green** (`evidence/teardown-green.log`): the regression plus the four MA-16 files with PostgreSQL 16 gave 20 tests, 20 pass. The e2e and teardown files run 20 times in a row passed 20 of 20, with host load average around 106–146.
