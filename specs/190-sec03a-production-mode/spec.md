# Spec: SEC-03a production mode refuses to start without staff identity (#190)

**Feature:** #172 SEC-003 · **Type:** deterministic, P0, 3 pts · **Depends on:** none ·
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-10.md` (#190 and shared contract K1)

## User story
As a clinic owner, I want a production deployment that cannot run in anonymous local mode, so that every approval
and prescription is signed by a verified person.

## Acceptance criteria
- **AC1 Explicit mode.** `VET_MODE` must be `development` or `production`. The process refuses to start when it is
  missing or has any other value, with a value-free message that names `VET_MODE`. `lib/startupChecks.js`
  `operatingMode(env)` is the only parser. The Docker image sets `ENV VET_MODE=production`; local Compose sets
  `development`; the deploy Compose file pins `production`; `.env.example` documents it as required.
- **AC2 Production startup gate.** With `VET_MODE=production`, startup fails unless `VET_CLINIC_ID` is set; staff OIDC
  is configured (`VET_OIDC_ISSUER`, `VET_OIDC_CLIENT_ID`, `VET_OIDC_REDIRECT_URI`); `VET_STAFF_MEMBERS` is a
  non-empty, valid staff map; and `VET_MCP_DIRECT_WRITES` is not enabled. Every failing reason is reported at once,
  naming variables and never their values.
- **AC3 Anonymous approval unavailable in production.** The approval routes and the approval gate require a verified
  staff reviewer in production, even if the code path is reached (an app built in production mode without staff OIDC
  refuses to build; the gate refuses a non-staff reviewer).
- **AC4 Unscoped MCP writes unavailable in production.** `agent-home/mcp/server.js` refuses direct writes unless the mode
  is `development` (missing `VET_MODE` in the MCP process fails closed), even with `VET_MCP_DIRECT_WRITES=true`.
- **AC5 No local-mode prescriber skipping in production.** The prescriber gate never treats a missing clinic identity as
  "local development approval" in production: medication and visit-summary approvals are refused.
- **AC6 Development mode is loud.** Startup logs one prominent line, "VetScribe is running in DEVELOPMENT mode: not for
  real clinic data"; `GET /api/config` returns `{ mode }`; the UI shows a persistent banner "Development mode: not for
  real clinic data" (absent in production).

## Non-functional and security rules
- Error and log text names variables only; secrets, client IDs, staff maps and clinic IDs never appear.
- Startup errors carry `expose: true` (K3) because operators should see them.
- Tests that start the server set `VET_MODE=development` unless they are about production mode.

## Clarifications
1. *Confidential client secret.* The app supports public PKCE clients (no secret) and confidential clients; there is no
   configuration that declares a client confidential, so `VET_OIDC_CLIENT_SECRET` stays optional. A configured client
   that needs a secret fails at the provider, never anonymously. Recorded in `converge.md`.
2. *Library construction.* `createApp()` is the in-process library used by tests; it reads the mode through
   `operatingMode(env, { fallback: "development" })`. The process entry point `start()` (and therefore every image and
   Compose deployment) uses the strict form, so a running process always has an explicit mode.
3. *MCP process.* The stdio MCP server is started by MCP clients, outside `start()`. It falls back to `production`
   (fail closed) so direct writes need an explicit `VET_MODE=development`.
4. *"Enabled"* for `VET_MCP_DIRECT_WRITES` means any value other than empty or `false`.
