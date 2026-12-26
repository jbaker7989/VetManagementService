# Plan: SEC-03a production mode (#190)

## Inventory (main at 650b194)
- `server.js` `start()` had no mode: without `VET_CLINIC_ID` it ran anonymously; with it, `createApp` required OIDC.
- `lib/approvalGate.js` `prescriberStatus`: `!env.VET_CLINIC_ID` meant "Local development approval" for medications and
  visit summaries; `approve()` accepted any reviewer the route passed.
- `agent-home/mcp/server.js`: direct writes when `!VET_CLINIC_ID && VET_MCP_DIRECT_WRITES === "true"`.
- `lib/agentSession.js` validates `VET_STAFF_MEMBERS` at import time, before `start()` runs.

## Design (K1)
1. **One parser.** `lib/startupChecks.js`: `operatingMode(env, { fallback })` (strict unless a fallback is given; an
   unknown value always throws), `productionProblems(env)` (ordered `{ variable, message }` list, names only),
   `assertOperatingMode(env)` (one exposed error listing every problem), `DEVELOPMENT_WARNING`,
   `directMcpWritesRequested(env)`. Errors carry `expose: true` (K3).
2. **Entry guard.** New `lib/startupGuard.js`, imported by `server.js` right after `dotenv/config`: when `server.js` is
   the process entry point it runs `assertOperatingMode(process.env)` before any other module loads, logs the message
   and exits 1. As a library import it does nothing. `start()` repeats the check (programmatic callers) and logs the
   development warning once.
3. **createApp.** `operatingMode(env, { fallback: "development" })`; in production it runs `assertOperatingMode(env)`
   and requires staff OIDC. `GET /api/config` returns `{ mode }` (new `ROUTE_INVENTORY` row). The approve and reject
   routes refuse a non-staff actor in production (403, durable denial) before touching the gate.
4. **Gates.** `lib/prescriberGate.js` `localApprovalAllowed(env)`: development and no clinic only. `approvalGate`
   uses it in both local branches and refuses a non-staff reviewer in `approve()` in production (`STAFF_REQUIRED`).
5. **MCP.** `operatingMode(process.env, { fallback: "production" })`; direct writes need development mode.
6. **UI.** `public/index.html` banner element (reuses the existing `.rx-catalog-warning` style, so no CSS change);
   `public/app.js` unhides it when `/api/config` says development.
7. **Deploy.** `Dockerfile` `ENV VET_MODE=production`; `docker-compose.yml` `VET_MODE: development`;
   `docker-compose.deploy.yml` `VET_MODE: production` (pinned, not interpolated). `.env.example` documents it.
8. **Tests' env.** `test/helpers/app.js` `startTestApp` defaults `VET_MODE=development`; new
   `test/helpers/serverEnv.js` `devServerEnv()` wraps every spawned `node server.js` environment; Docker tests that run
   without OIDC set development.

## Tests (TDD, RED first: `evidence/red.log`)
| Level | File | Proves |
|---|---|---|
| Unit | `test/production-mode-unit.test.js` | parser, fallback rules, problem list and order, value-free messages, staff-map validation, dev warning, `localApprovalAllowed` |
| Integration | `test/production-mode-integration.test.js` | real gate + SQLite: production refuses non-staff approval and local prescriber skipping; createApp refuses production without OIDC; `/api/config` over HTTP; real OIDC flow in production; real MCP process refuses direct writes in production and without a mode |
| E2E | `test/production-mode-e2e.test.js` | real `node server.js`: missing/unknown mode, all production problems on one line, development warning + `/api/config` |
| Browser | `test/browser/dev-mode-banner.browser.test.js` | Chromium: banner on the real development app; none in production or when the mode is unreadable |
| Docker | `test/docker/production-mode.docker.test.js` | image Env, image refuses production without identity and unknown modes, starts in development; Compose modes |
