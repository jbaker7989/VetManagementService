# Plan: #185 HA-09

## Approach
Build K3 against the K1 interface, using a stub with the same shape (`test/helpers/providerPoolStub.js`). #214 told us mid-round that `candidates()` is async, so the stub's is too. Callers recognise the all-down error by its code, `PROVIDER_UNAVAILABLE`, through `lib/agents/providerOutage.js`. That way the same code works with #214's real `ProviderUnavailableError` and with the stub.

## Design

**Job worker (`lib/agents/jobs.js`)**
- `claimJob(job, at, leaseMs, { available })`. A `deferred` job is due when one of these holds:
  - a provider can serve its agent and its `nextAt` has come;
  - it's more than 24 h old. It's then claimed only so it can be closed as `too_old`.
- `queued` and `running` claims don't change.
- `deferredPatch(job, at, { digest, retryMs })`:
  - status `deferred`;
  - attempts minus one (the claim's attempt given back);
  - `deferredAt` and `sourceDigest` kept from the first deferral;
  - `nextAt = at + retryMs`.
- `createAgentJobs({ providerPool })`:
  - asks `candidates()` for each draft agent before the claim transaction, because it's async and the claim decision is synchronous;
  - checks again right before the first model call, so an outage leaves no agent-message row;
  - when a run throws `PROVIDER_UNAVAILABLE`, it defers: the run ends `failure` / `provider_unavailable`, and `agent.job_deferred` is audited once.
- A job with a `sourceDigest` is compared with the visit's current source fields before it runs. A mismatch closes it as `source_changed`.
- The owner stays `open` while deferred, so the existing claim, list and startup recovery see it.

**Storage**
- The job state is jsonb (PostgreSQL) or JSON (SQLite) data in `agent_jobs`, so `006-agent-job-deferral.sql` isn't needed and no adapter changes.
- A new contract test, run on both adapters, puts, claims, transitions and reopens a deferred row.

**HTTP (`server.js`)**
- The new `providerPool` option is injected; it defaults to `null` until #214 wires it in.
- `GET /api/agents/status`.
- Chat and intake NDJSON errors carry the code through a `turnError` helper.
- Ask Rx maps `provider_unavailable` to 503.
- `agent.provider_unavailable` is audited through the HTTP audit recorder.

**Ask Rx (`lib/rxAgent.js`)**
- The consultation catch recognises the code.
- It logs an error message row, so the agent-message chain stays complete.
- It returns `{ ok: false, code: "provider_unavailable" }`.

**Audit vocabulary**
- `provider_unavailable` is added to `METADATA_REASONS` (`lib/auditEvents.js`; the coordinator approved it, and #214 adds the same token).
- It's also added to the HTTP audit's metadata reason allowlist (`lib/httpAudit.js`), the same file as `ROUTE_INVENTORY`.

**UI**
- `public/index.html` gets `#providerBanner` (`role="status"`, hidden).
- `public/agents.js` gets `watchProviderStatus()`, which polls `/api/agents/status` every 15 s and keeps its state when a read fails.
- `public/app.js` starts it for signed-in staff, and refreshes it at once on an NDJSON `PROVIDER_UNAVAILABLE` error.

## Tests (test-first; red run in `evidence/red.log`)

| Level | File | What it shows |
|---|---|---|
| Unit | `test/ha09-provider-outage-unit.test.js` | Deferred claim rules, attempts given back, staleness while deferred, the error contract, the stub, the audit vocabulary, the route inventory |
| Integration (SQLite + PostgreSQL) | `test/ha09-provider-outage-integration.test.js` | Defer then resume, stale on source change, a 25 h outage ends stale, mid-run deferral with re-check, `evalSuite: "none"` never uses the secondary (stub now, real pool at integration), chat/intake/Ask Rx mapping and audit, the status route |
| Contract (both adapters) | `test/storage-contract/authority.test.js` | A deferred row survives claim, transition and reopen |
| End-to-end | `test/ha09-provider-outage-e2e.test.js` | OIDC staff and HTTP: close a visit during an outage, the status reports down, the job is deferred, the provider comes back, the draft appears and is approved |
| Browser | `test/browser/provider-banner.browser.test.js` | The banner shows, then clears; it stays hidden while providers serve |

## Risks
- **Before #214 merges,** `server.js`'s pool defaults to `null` and `lib/agentSession.js` passes none to the jobs. Codex wires the real pool at integration. Until then a job defers only when a model call throws the code.
- **A model that fails mid-run with `PROVIDER_UNAVAILABLE`** after a partial attempt is retried every 15 s until it succeeds or goes stale at 24 h. No attempt is used up, but model calls can repeat. The pool's breaker keeps `candidates()` empty during a real outage, so the pre-check stops it.
