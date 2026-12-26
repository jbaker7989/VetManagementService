# Tasks: #185 HA-09

- [x] T1. Read the plan (K1–K3 and the #185 section), the constitution and the issue.
- [x] T2. Ask the coordinator about `METADATA_REASONS` in `lib/auditEvents.js`. Approved; #214 adds the same token.
- [x] T3. Write the K1 stub `test/helpers/providerPoolStub.js`. `candidates()` is async, per #214's interface note.
- [x] T4. Write `lib/agents/providerOutage.js`: the code, the message and the `isProviderUnavailable` check.
- [x] T5. Write the failing tests: unit (AC1, AC2), integration on both adapters (AC1, AC2, AC3), contract, end-to-end (AC1, AC2) and browser (AC1).
- [x] T6. Record the red run in `evidence/red.log`, and commit the tests first.
- [x] T7. `lib/agents/jobs.js`: the deferred state, the claim rule, `deferredPatch`, the pool pre-check, the source-change staleness and the `agent.job_deferred` audit.
- [x] T8. `lib/auditEvents.js` and `lib/httpAudit.js`: the `provider_unavailable` reason and the `ROUTE_INVENTORY` entry.
- [x] T9. `server.js`: the `providerPool` option, `GET /api/agents/status`, the NDJSON error code, the Ask Rx 503 and the `agent.provider_unavailable` audit.
- [x] T10. `lib/rxAgent.js`: catch the outage error and return `provider_unavailable`.
- [x] T11. UI: the banner in `index.html`, `watchProviderStatus` in `agents.js`, and the wiring in `app.js`.
- [x] T12. Green: `npm test` with PostgreSQL 16 (`vet-pg-r11-185`), both eval replays and `npm run test:browser`.
- [x] T13. Write `converge.md` (each AC → its tests, and the scope notes).
- [ ] T14 (Codex, integration). Replace the stub with #214's pool where its tests allow, and wire `providerPool` into `lib/agentSession.js` (the jobs) and `server.js` `start()`/`createApp` (the status route). Then run the AC3 real-pool test, which skips until `lib/agents/providerPool.js` exists.
