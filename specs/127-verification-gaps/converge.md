# Convergence #127

All seven acceptance items are implemented. The constitution, issue, clarify/checklist/analyze steps and unit/integration/e2e mapping are recorded in spec.md, plan.md and tasks.md.

1. Synthetic provider supports aud, nonce, iss, exp and sub claim overrides. Real callbacks assert 401, no staff cookie/session or successful login, and protected reads remain unauthorized. Five valid-claim negative controls failed with 302 before the provider applied overrides; final five rejection tests pass without production OIDC changes.
2. Real stdio calls send actor, clinicId and initiator spoofing arguments on list_patients, find_patient and list_visits. SQLite workflow events retain only the configured integration actor and initiator; no spoofed identifiers occur in the durable events.
3. Setup guide now documents API URL/token, explicit propose scope and matching integration ID. The token is opaque locally, so the existing /api/me now exposes only the authenticated propose client's own stable integration/clinic IDs. MCP checks these at startup before storage binding or workflow creation whenever scoped HTTP proposal settings are present and propose is enabled. Mismatches, invalid configuration and unavailable APIs refuse startup with value-free messages. No client registry replication or new route is required; the existing route inventory's permission entry is updated. Read-only scoped MCP with no HTTP settings still starts; upserts then fail for missing proposal settings. Existing unreachable-API expectations were updated to the earlier startup refusal, while general workflow e2e retains reads/intake and tests missing HTTP settings. Real approved/rejected proposals assert every integration actor/initiator uses the same ID and clinic.
4. rxAdmin denial uses httpAudit.record, including its guard, sanitization and nonthrowing append boundary. GET and PUT remain 403 when audit append throws.
5. HTTP readiness covers both collections, null/missing-id/array/string/number rows, both aliases and GET/HEAD. SQLite cases repair data with UPDATE while preserving the row/key/position. Legacy cases repair pre-cutover JSON and recover without restarting. Generic envelopes, empty HEAD bodies, no-store and independent liveness are checked.
6. Shared test-only retry helper passes a single five-second deadline signal to HTTP probes and waits briefly between stale 503 responses. Legacy-history, duplicate-ID and health post-repair single-shot assertions use it. Production readiness timing and storage checks are unchanged. Other readiness matches concern fresh startup or still-unready/draining states, not post-repair recovery.
7. README readiness row and production runbook identify the SQLite records table as the post-cutover repair target and JSON files as compatibility copies. Before cutover, malformed legacy JSON remains the repair target.

## Validation

All required checks passed (Node 24.20.0):

| Check | Final result |
| --- | --- |
| `npm test` | 793/793 passed, 1 suite, no failures/cancellations/skips; 42.56 s |
| `npm run test:eval -- --replay` | 36/36 cases passed, capture and safety 100% |
| `npm run test:eval -- --suite rx --replay` | 23/23 cases passed, all Rx metrics 100% |
| `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | 27/27 passed, no failures/cancellations/skips |
| Readiness stability: health, legacy-history-e2e and duplicate-identifiers | Five consecutive runs, each 31/31 passed (155/155 total) |
| Focused identity/MCP/workflow/HTTP audit/Rx | 57/57 passed; later MCP/Rx correction check 33/33 passed |
| `git diff --check` | Clean |

The first full run had 789/793 passing: three overbroad assertions inserted into unscoped creator-isolation fixtures and an older Rx test expecting 500 on the now-correct 403 denial. An intermediate focused correction still matched the deliberately different creator-isolation client; the added cross-process consistency assertion now lives only in the scoped proposal e2e cases. The existing Rx test now explicitly expects 403 for the non-admin role; admin enablement failures retain their previous behavior. Final full run passed all 793 tests with no skipped tests.

Replay report artifacts (ignored): `eval/reports/2026-12-24T18-37-53-084Z.json` and `eval/reports/rx-63aa4c07-5b05-4738-abde-a412a73e7e3b.json`. Readiness stability command was `node --test test/health.test.js test/legacy-history-e2e.test.js test/duplicate-identifiers.test.js`, run sequentially five times. Failing-first details are in tasks.md. All fixtures are synthetic and temporary; no clinic memory JSON or environment files were inspected or modified by the worker. No workflows were changed, so actionlint is not applicable. No repository settings, labels, secrets or issue mutations were made.


The completion gate is satisfied: 30 net additional tests cover all seven items, including new unit, integration and e2e coverage. No implementation work remains. Delivery is one coauthored commit and a PR against main; the coordinator reviews and merges. Deploy the updated web API before starting HTTP-enabled scoped MCP, and keep its configured ID aligned with the token-backed client ID.
