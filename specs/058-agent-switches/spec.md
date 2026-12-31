# #58 MA-16 Per-clinic agent switches and kill switch

**Issue:** [#58](https://github.com/jbaker7989/VetManagementService/issues/58) · **Round:** 17 · **Priority:** P1 · **Points:** 3 · **Depends on:** #55 (registry, done)
**Plan:** `docs/product/02-planning-and-alignment/plan-development-rounds-17-18.md`, section "#58 — MA-16 per-clinic switches and global kill switch".
**Already built in #168:** per-clinic on/off with audit, off by default, `VET_AUTONOMOUS_AGENTS` deployment switch, admin-only API.

## Story
As a clinic admin, I want to turn each agent on or off for my clinic instantly, so a misbehaving agent can be stopped without a deploy.

## Acceptance criteria
Issue criteria verbatim (I1 to I4), then the round plan's traceable criteria (AC1 to AC4). AC*n* refines I*n*.

- **I1** Admin UI and API to view and set each agent's state (off, on, paused); changes are audited with who and why.
- **I2** Turning an agent off stops new runs immediately and cancels its queued jobs; in-flight runs finish but their proposals are marked 'from a disabled agent'.
- **I3** A global environment kill switch disables all non-clinic agents regardless of clinic settings.
- **I4** The UI hides buttons for disabled agents; the API returns 409 'agent disabled'.

- **AC1** Admin UI/API can inspect and set `off`/`on`/`paused`. Every change (and every refused attempt) is audited with the actor and a reason. Unknown states, missing reasons and non-admins are refused; nothing changes on a refusal.
- **AC2** `off` blocks new work and cancels queued work in the same transaction as the change. `paused` holds queued work and new events without running them; turning the agent back `on` resumes held work. Work that had already started (a workflow run exists) completes and its proposal is marked as from a disabled agent. Nothing claims an in-flight model call was cancelled.
- **AC3** The environment kill switch `VET_AGENTS_KILL_SWITCH=true` overrides every per-clinic setting for every non-clinic agent: the draft agents (bill-draft, visit-summary, owner-reminder, triage) and rx-recommendation. The clinic (chat) agent is unaffected. Parsing is strict.
- **AC4** The UI hides run buttons for any agent whose effective state is not `on`. Every API admission path returns HTTP 409 `{ "error": "agent disabled", "code": "agent_disabled" }` for a disabled agent, so a direct API call cannot bypass the hidden button.

## Admission paths in scope
1. Record events (`visit.checked_in`, `visit.closed`, `followup.scheduled`) queuing jobs inside `store.commitChangeIn`.
2. Staff re-run, `POST /api/visits/:id/agent-runs` → `agentJobs.request`.
3. Worker claim and `process()` in `lib/agents/jobs.js` (including retries after a failed attempt and deferred jobs).
4. Ask Rx / `consult_rx_agent` (rx-recommendation) — kill switch only; its per-clinic switch stays the eval-gated MA-07 enablement.

## Out of scope
- Eval gating before enabling (MA-07 / #163).
- Per-clinic off/on/paused for rx-recommendation (it keeps its eval-gated `rx.enablement`; see clarify Q2).
- Budgets and daily caps that pause agents (#59).
