# Tasks: #190 SEC-03a

- [x] T1 Spec, plan and tasks from the issue and the round 10 plan (K1).
- [x] T2 RED: unit `test/production-mode-unit.test.js` (AC1, AC2, AC5, AC6).
- [x] T3 RED: integration `test/production-mode-integration.test.js` (AC3, AC4, AC5, AC6).
- [x] T4 RED: e2e `test/production-mode-e2e.test.js` (AC1, AC2, AC6).
- [x] T5 RED: browser `test/browser/dev-mode-banner.browser.test.js` (AC6).
- [x] T6 RED: Docker `test/docker/production-mode.docker.test.js` (AC1, AC2, AC6). Saved all to `evidence/red.log`.
- [x] T7 `lib/startupChecks.js` K1 exports; `lib/startupGuard.js` entry guard.
- [x] T8 `lib/prescriberGate.js` `localApprovalAllowed`; `lib/approvalGate.js` identity checks.
- [x] T9 `server.js`: guard import, `start()` check and warning, createApp mode, `/api/config`, approval-route check;
      `lib/httpAudit.js` `ROUTE_INVENTORY` row.
- [x] T10 `agent-home/mcp/server.js` direct-write refusal.
- [x] T11 `public/index.html` and `public/app.js` banner.
- [x] T12 `Dockerfile`, `docker-compose.yml`, `docker-compose.deploy.yml`, `.env.example`.
- [x] T13 Test env: `test/helpers/app.js`, `test/helpers/serverEnv.js`, spawn sites, `test/mcp-approval.test.js`,
      Docker tests.
- [x] T14 Docs: production runbook (configuration: VM bootstrap `.env` and the mode table), AUD-001 setup.
- [x] T15 Green: `npm test` with PostgreSQL 16, both eval replays, `test:browser`, `test:docker`. Converge.
