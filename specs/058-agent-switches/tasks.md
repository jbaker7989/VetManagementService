# Tasks: #58 MA-16 per-clinic switches and kill switch

- [x] T1 Read the constitution, the round-17 plan's #58 section, `gh issue view 58` (and the #168 backlog comment), `lib/agents/jobs.js`, `lib/store.js`, `server.js`, `public/agents.js`.
- [x] T2 `spec.md`, `clarify.md`, `checklist.md`, `plan.md`, this file.
- [x] T3 Write the failing tests below; save `evidence/red.log`. Result: 10 node tests 0 pass / 10 fail; browser 2 tests 0 pass / 2 fail.
- [x] T4 `lib/agents/switches.js` and audit metadata keys.
- [x] T5 Store: `getAgentState`/`setAgentState`, enqueue by effective state, job transitions on switch.
- [x] T6 Jobs: held claim rule, state checks in `process()`/retry, in-flight marking, 409 in `request()`.
- [x] T7 Approval marking; server routes and kill switch; process wiring for agentJobs and rx.
- [x] T8 UI: switch controls, hidden buttons, disabled-agent marking.
- [x] T9 Update existing #168 tests to the new body/API; docs.
- [x] T10 Green: new tests, `npm test`, browser test, `git diff --check`; `evidence/green.log`.
- [x] T11 `converge.md`.

## AC-to-test map
| AC | Level | File | Test |
| --- | --- | --- | --- |
| AC1 (states, reasons) | Unit | `test/ma16-switches-unit.test.js` | `readAgentState fails closed`; `validateSwitchChange requires a known state and reason` |
| AC2 (job transitions) | Unit | same | `switchPatch cancels on off, holds on pause, resumes on on, and leaves running work alone`; `enqueueStatus by effective state` |
| AC3 (precedence) | Unit | same | `kill switch parsing is strict`; `effectiveAgentState precedence matrix` |
| AC4 (contract) | Unit | same | `AGENT_DISABLED is the 409 agent disabled body` |
| AC1 | Integration (authenticated HTTP + SQLite) | `test/ma16-switches-integration.test.js` | `an admin sets each state with a reason; refusals change nothing and every attempt is audited` |
| AC2 | Integration | same | `off cancels queued jobs in the switch transaction; paused holds and on resumes` |
| AC2 | Integration | same | `an in-flight run switched off finishes and its proposal is marked from a disabled agent` |
| AC2 | Integration | same | `paused while claimed but not started returns the job to held without using an attempt` |
| AC3 | Integration | same | `the kill switch overrides an on clinic setting for events, re-runs and the agent list` |
| AC1, Q10 | Integration | same | `tenant isolation: another clinic's admin cannot switch, and one clinic's switch never touches another's jobs` |
| AC4 | Integration | same | `every disabled state returns 409 agent disabled on the re-run API` |
| AC2 (cross-process, both adapters) | Integration (SQLite and PostgreSQL 16) | same | `(SQLite|PostgreSQL): a switch in one process holds, resumes and cancels the jobs another process's worker sees` (added during T5; red recorded against 3bc4e31) |
| AC1, AC2, AC4 | E2E (OIDC staff sign-in, HTTP, worker) | `test/ma16-switches-e2e.test.js` | `admin pauses, resumes and turns off an agent through the API; queue and runs follow` |
| AC3 | E2E (production-shaped startup) | same | `a process started with VET_AGENTS_KILL_SWITCH=true has no agent worker and no rx agent; a typo stops startup` |
| AC1, AC4 | E2E (Chromium, real `public/` code) | `test/browser/agent-switches.browser.test.js` | `admin sees state controls; run buttons only for on agents; disabled draft is marked` |
