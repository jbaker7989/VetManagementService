# Plan: #58 MA-16 per-clinic switches and kill switch

## Design
- **D1 `lib/agents/switches.js` (new, pure).** `AGENT_STATES` (`off`, `on`, `paused`), `SWITCH_REASONS`, `readAgentState(raw)` (unknown or missing → `off`), `validateSwitchChange({ state, reason })` (400 on anything else), `agentKillSwitch(env)` (strict), `effectiveAgentState(clinicState, { killSwitch })` → `{ state, cause }` with cause `kill_switch` | `clinic`, `enqueueStatus(state)` for new events, `switchPatch(job, state, at)` for existing jobs, and `AGENT_DISABLED` (the 409 body).
- **D2 Store (`lib/store.js`).** `getAgentState(id)` and `setAgentState(id, state, { actor, reason, requestId })`: one write transaction checks the actor (admin, or anonymous on an unbound development store), appends `agent.switch` with `agentState`, `previousState`, `switchReason`, `count` (jobs moved), sets the meta row, and applies `switchPatch` to that agent's open jobs. `getAgentSwitch` stays (`state === "on"`); `setAgentSwitch` is removed. `commitChangeIn` uses `enqueueStatus(effective state)` so killed/off events are `skipped`, paused ones `held`. The store reads the kill switch from an injected `agentKillSwitch` option, defaulting to the environment at call time.
- **D3 Audit (`lib/auditEvents.js`).** New enum metadata keys `agentState`, `previousState`, `switchReason`; reasons `agent_off`, `agent_paused`, `kill_switch` are not needed in metadata (jobs audit `cancelled`).
- **D4 Jobs (`lib/agents/jobs.js`).** `claimJob` never claims `held`. `process()` checks the effective state before the run starts: off/killed → skip, paused → back to `held` with the attempt given back. After the run has started the draft is parked whatever the state, with `disabledAgent` set when the state is no longer `on`. A failed attempt that would retry while paused is held; while off it is skipped. `request()` throws 409 `agent disabled` for any non-`on` effective state.
- **D5 Approvals (`lib/approvalGate.js`).** `trace.disabledAgent` is stored with the action and returned by `listForStaff`.
- **D6 Server (`server.js`).** `GET /api/agents` returns `killSwitch` and per agent `state` (effective), `clinicState`, `cause`, `enabled`. `PUT /api/agents/:id { state, reason }`. `POST /visits/:id/agent-runs` returns the 409 body for a disabled agent, no worker, or the kill switch. `createApp` reads the kill switch from its `env`, so an injected `agentJobs` cannot bypass it.
- **D7 Process wiring (`lib/agentSession.js`, `lib/rxAgent.js`).** With the kill switch on, `agentJobs` is `null` (no worker, no model calls), and `rxAgentEnabled` returns false so Ask Rx and `consult_rx_agent` are off; `rx.enablement` reports reason `kill switch`.
- **D8 UI (`public/agents.js`, `public/app.js`).** The switches panel shows each agent's state; an admin gets a state select, a reason select and Save. A kill-switch notice replaces the controls when it is on. "Draft … again" buttons only for effective `on`. The review queue title adds "from a disabled agent".

## Decisions
- Keep job transitions inside the switch's write transaction (D2), so a worker can never claim a job the switch has already cancelled or held: both use the same authority lock.
- `process()` re-checks the state, so a retry path that re-queued a job after a switch still never starts a new run.

## Files
`lib/agents/switches.js` (new), `lib/agents/jobs.js`, `lib/agents/jobRecords.js`, `lib/store.js`, `lib/auditEvents.js`, `lib/approvalGate.js`, `lib/agentSession.js`, `lib/rxAgent.js`, `lib/rx/enablement.js`, `server.js`, `public/agents.js`, `public/app.js`, `docs/devops/autonomous-agents.md`, `.env.example`, `lib/httpAudit.js` (rejections), tests.

## Risks
- Switch races with a claim: serialized by the authority write lock; covered by an integration test that switches off while a run is in its model call.
- Stale UI: the UI reloads the list after each change; the server is authoritative (409).
- Kill switch read at startup only (environment). Changing it needs a restart, as documented.
