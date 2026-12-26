# Converge: #185 HA-09

## AC → test

| AC | Level | Test |
|---|---|---|
| AC1 the outage error contract | Unit | `ha09-provider-outage-unit`: "the outage error is public, value-free and recognised by its code" |
| AC1 audit vocabulary | Unit | `ha09-provider-outage-unit`: "the outage audit events and reason are accepted by the closed vocabulary" |
| AC1 status route inventory | Unit | `ha09-provider-outage-unit`: "GET /api/agents/status is in the route inventory…" |
| AC1 chat and intake | Integration | `ha09-provider-outage-integration`: "chat and text intake show the unavailable message with its code, and audit the outage value-free" |
| AC1 Ask Rx | Integration | `ha09-provider-outage-integration`: "Ask Rx returns 503 with the unavailable message and code, and audits the outage" |
| AC1 status route | Integration | `ha09-provider-outage-integration`: "GET /api/agents/status reports the pool value-free; staff see no reasons, admins do" |
| AC1 banner | Browser | `browser/provider-banner`: "the unavailable banner shows while every provider is down", "the banner shows, then clears when the provider comes back", "no banner while providers serve" |
| AC1 + AC2 end to end | End-to-end | `ha09-provider-outage-e2e`: "a visit closed during an outage drafts by itself once the provider is back, and the banner status follows" |
| AC2 state transitions | Unit | `ha09-provider-outage-unit`: the three "AC2" tests (deferred claim rule, attempts given back, stale while deferred) |
| AC2 defer and resume | Integration (SQLite, PostgreSQL) | "a job closed during an outage is deferred without using an attempt, then resumes and drafts" |
| AC2 source change | Integration (SQLite, PostgreSQL) | "a deferred job whose source visit changes goes stale instead of drafting" |
| AC2 25-hour outage | Integration (SQLite, PostgreSQL) | "a 25-hour outage ends with the job stale, never run late" |
| AC2 mid-run outage | Integration (SQLite, PostgreSQL) | "an outage found mid-run (the model call itself) also defers, and re-checks later" |
| AC2 both adapters | Contract (SQLite, PostgreSQL) | `storage-contract/authority`: "agent jobs hold a deferred state through claim, transition and reopen" |
| AC3 secondary provider | Integration | "a draft agent with evalSuite \"none\" never uses the secondary provider": runs on the K1 stub now; the `#214 provider pool` variant **skips until `lib/agents/providerPool.js` exists** and runs at integration |

**AC1's breaker and AC3's secondary provider** are delivered by #214 (K1/K2), as the plan says. #185 adds no second mechanism.

## Results (host load average 40–55 from parallel workers)

| Command | Result |
|---|---|
| `npm test` with `VET_PG_TEST_URL` (postgres:16 `vet-pg-r11-185`) | **Run 1:** 1471 tests, 1468 pass, 2 fail, 1 skip. The failures were `ha02-health-clock-e2e` (PostgreSQL skew) and `mcp-approval` "pending until expire" (a 1 ms mock-timer edge). Both passed when rerun alone, twice (34/34). **Run 2** (final code): 1471 tests, 1469 pass, 1 fail, 1 skip. The failure was `eval-replay` "CLI replays every golden case", killed by SIGTERM after 170 s; it passed alone (4/4). The skip is the AC3 real-pool test. |
| `npm run test:eval -- --replay` | PASS: capture 100%, safety 100%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases, all metrics 1.0 |
| `npm run test:browser` (`QA_CHROME`, Google Chrome) | **Run 1:** 56 tests, 55 pass, 1 fail. The failure was `network.browser` "a late upload preview…", which passed alone 3 out of 3 and in the whole file twice (12/12). **Run 2:** 56/56 pass. |
| `npm run test:docker` | Not required for #185 (the plan names it for #214 and #208). |

## Scope notes
- **`lib/auditEvents.js`:** one additive `METADATA_REASONS` entry, `provider_unavailable`, approved by the coordinator. It's on its own line so it merges simply with #74's `patient_deceased`. #214 adds the same token, so Codex dedupes it at merge.
- **`lib/httpAudit.js`:** besides the `ROUTE_INVENTORY` entry, `provider_unavailable` is added to the HTTP audit's own metadata `reason` allowlist. Without it, `agent.provider_unavailable` events recorded through the HTTP recorder lose their reason. Same file, additive.
- **`server.js`:** the edits are the status route, the NDJSON error mapping (chat and intake), the new `providerPool` option, and the Ask Rx 503 mapping. Ask Rx is a JSON route, not NDJSON, but K3 lists it with chat and intake.
- **Files left unchanged:** `lib/agents/jobRecords.js`, `lib/storage/*Authority.js`, `lib/storage/authorityPort.js` and the migration.
  - The deferred state is data in the existing `agent_jobs` table (jsonb/JSON), so `006-agent-job-deferral.sql` wasn't needed.
  - The contract suite covers it on both adapters.
- **`lib/agentSession.js` is unchanged.**
  - Chat and intake errors are caught in `server.js`, where the NDJSON is written.
  - There's no real pool on `main` to pass to `createAgentJobs`.
  - **For Codex at integration:** pass #214's pool as `providerPool` to `createAgentJobs` (agentSession) and `createApp` (server.js `start()`), and replace `test/helpers/providerPoolStub.js` where its tests allow.
- **K1 interface change from #214, received mid-task:** `candidates()` is async, and the stub matches. Because the claim decision is synchronous, the job worker asks the pool for every draft agent before the claim transaction.

## Known limits (for review)
- **Where the source digest comes from:** it's taken at the first deferral, not when the job was queued. A source change between queueing and the first deferral isn't detected; the draft still conflicts at approval through the existing base digest.
- **A model call that throws `PROVIDER_UNAVAILABLE`** while the pool reports candidates is re-checked every 15 s with no attempt used. It's bounded by the 24-hour staleness limit. In a real outage, the breaker keeps `candidates()` empty, so the pre-check stops it before any call.
- **A deferred job whose agent was switched off** waits until a provider is back or it goes stale. It's then closed as `agent_off` or `too_old` and never run.
