# Converge #17

Toolchain: Node v24.20.0, npm 12.1.0, @modelcontextprotocol/sdk ^1.30.0. No LLM key or network is used, and all fixtures are synthetic.

## RED (before production change)
- `node --test test/agent-workflow-unit.test.js test/agent-workflow-integration.test.js test/agent-workflow-e2e.test.js`
  - `evidence/red.log`: 3 files fail with ERR_MODULE_NOT_FOUND (the new modules do not exist yet).
  - `evidence/red-behavior.log`: interface skeletons only, production unchanged; 0/15 pass.
- Bug-first failures:
  - MCP stdout corrupted by `bulk_intake` (`Unexpected token 'i', "intake: cr"... is not valid JSON`).
  - MCP keeps serving a north-bound volume with no VET_CLINIC_ID ("the server must stop instead of serving anonymously").

## GREEN
Lane plus #25 (6faff2a), applied in a throwaway local worktree and not committed in this lane:
- Focused, same command run 3 times: 15/15 pass each run, 0 fail, 0 skipped (`evidence/green-focused-with-25.log`).
- `npm test`: 215 tests, 215 pass, 0 fail, 0 skipped (`evidence/green-full-with-25.log`).
- `QA_CHROME=… npm run test:browser`: 10/10 pass (`evidence/browser-with-25.log`).

Lane only (this commit, without #25), `npm test`: 210 tests, 208 pass, 2 fail (`evidence/lane-only-without-25.log`).
- Both failures are MCP spawns hitting ERR_MODULE_NOT_FOUND for `lib/clinicBindingGuard.js`, the true #25 dependency: the new MCP E2E and the existing "AUD-001 integration attributes MCP stdio calls…".
- In this lane the guard E2E passes only because the process cannot load. It proves the guard genuinely (exit 1, `refusing to start (storage_unavailable)`) only once #25 is integrated.

Not run by this worker: `npm run test:docker`. The coordinator runs Docker and the integrated gates.

## Residual limits
- The pi agent SDK session is not driven by a live model in tests. A deterministic driver calls the real `createSessionTools` wrappers, so `agentSession.getOrCreateSession` run propagation is exercised only by type and shape, not by a live pi turn.
- The delivery outbox is a reusable boundary with no production caller and no real transport. Unsupported providers are inventoried; the synthetic transport is for tests and drills only.
- Recovery is bounded at 100,000 scanned events per start. If the budget is exhausted, it records a failure-outcome `workflow.recovery` and does not advance its checkpoint.
- MCP runs killed by SIGKILL stay unended; the web server does not close them, by design.
- Snapshot evidence is recorded every interval even when nothing changed (`recordCount:0`).
- `server.js` overlaps with #25's `ensureClinicBinding` block and #19's route registration (imports at top). Patches applied cleanly onto 6faff2a.

## Review follow-up converge: leases, MCP crash recovery and exclusive delivery claims
Contract: `docs/product/02-planning-and-alignment/cycle-2-recovery-and-delivery-contract.md` (0877475). The interface and state rules were pinned in spec.md before any test was written.

### AC → named tests (`test/cycle2-lease.test.js`, all new)
| Test | Level | Contract requirement |
|---|---|---|
| `C2L unit: lease status and delivery-claim decisions …` | unit (`lib/leases.js`) | expiry/fencing states; busy/unresolved/attempt/done/exhausted claim decisions |
| `C2L integration: an expired lease cannot be renewed or written under; recovery claims it exactly once even when raced` | real SQLite + 2 real recovery processes racing | fencing of audit and mutation writes; expired-versus-renew; atomic recovery claim; no duplicate terminals |
| `C2L integration: per-source recovery progress never hides MCP work …` | real SQLite + renewing and SIGKILLed lease processes | per-source checkpoint; only expired leases recovered; live holder untouched |
| `C2L integration: concurrent processes contend for one delivery; only the claim owner calls the transport` | 4 real processes, durable file witness | exclusive attempt in one transaction; losers never call the transport |
| `C2L integration: SIGKILL after the claim …` | real processes, durable witness | claim held until expiry; unknown recorded before retry; keyed retry of unresolved recipients; no resend after completion |
| `C2L e2e: MCP heartbeats keep a connection open; a SIGKILLed connection is recovered by the next MCP start …; a stalled one is fenced` | real MCP SDK stdio servers, SIGKILL and SIGSTOP/SIGCONT | heartbeat renewal; normal restart recovery entry with the system principal; fenced process stops serving and writes nothing more; stdout protocol-only |

### RED (before implementation, with interface skeletons only)
`node --test --test-timeout=60000 test/cycle2-lease.test.js` gave 0/6 pass (`three-cycle-evidence/cycle2-lease-red.log`). The race test reproduced the real defect: four processes sent every recipient twice (`claim-op-1:r-1` ×2 …) through a replayed, shared `delivery.attempt`.

### Existing tests updated to the contract (not weakened)
- `workflow-crash-child.js` sets an injected 200 ms delivery lease. `agent-workflow-integration` ("a crashed process leaves explicit unknown…"), `cycle2-review` C2R-17-5 and the spawned-server E2E now wait for that lease to expire before expecting `unknown`. C2R-17-5 additionally asserts that nothing is declared while the claim is still unexpired. The server E2E sets `VET_RECOVERY_INTERVAL_MS=100` and waits for the periodic sweep.
- The ordering check in `agent-workflow-integration` (intent → attempt → send) now also observes appends committed inside the claim transaction.
- `.env.example` documents `VET_WORKFLOW_LEASE_MS` and `VET_RECOVERY_INTERVAL_MS`.

### GREEN (see the review report for the SHA)
- Focused (9 files): 47/47 (`cycle2-lease-focused.log`).
- `npm test`: 242/242, 0 skipped (`cycle2-lease-npm-test.log`).
- Lease file, three repeated runs: 6/6 each (`cycle2-lease-repeat.log`).
- Browser: 10/10 (`cycle2-lease-browser.log`).
- Docker: 18/18, 0 skipped (`cycle2-lease-docker.log`).

### Limits
- Leases rely on one host clock shared by every process on the volume. SQLite is local transactional durability, not a distributed lock service.
- Delivery is not exactly-once: a crash after a provider accepted a message but before the outcome committed causes a keyed resend, which only a provider that honours `operationId:recipientId` suppresses.
- No production caller and no real transport exist; the synthetic file-witness transport is test-only.
- ~~`recoverUnknown` still scans all delivery attempt/outcome events (bounded by history size, not capped).~~ Superseded: the final independent review reproduced this as defect C2F-17-1 and bounded it (see below). Run recovery is capped at 100 × 10 per sweep.
- MCP runs started before this change have no lease. They stay unended unless an operator closes them; no outcome is fabricated for them.
- Chat/intake runs remain recovered by web-server restart and in-process liveness: a single web server per volume is assumed.

## Final independent review converge: bounded delivery recovery (C2F-17-1)
Report: `docs/product/02-planning-and-alignment/cycle-2-final-claude-review.md`.
The contract requires bounded sweeps with eventual progress. `recoverUnknown` (run by `server.js` at start and every `VET_RECOVERY_INTERVAL_MS`) paged through every `delivery.outcome` and `delivery.attempt` event in the clinic, held all outcome request IDs in memory, and grew with history on every sweep. It is now driven by expired `delivery` leases, in `limit` × `maxPasses` (default 100 × 10) claims per sweep. Each claim reads at most 20 attempt pages.

| Test (`test/cycle2-final-review.test.js`) | Level | Requirement |
|---|---|---|
| `C2F-17-1 unit: the unknown-outcome sweep is driven by bounded expired-claim pages, never a full-history scan` | unit (stub port isolates the sweep logic) | bounded passes; continuation across sweeps; no duplicates; bound validation |
| `C2F-17-1 integration (real SQLite): a sweep over a large delivery history reads a bounded number of events …` | real SQLite, 15,000-event history, real stalled owners | no full scan; ≤ 500 events read per bounded sweep; eventual progress 2,2,1,0; the live owner is not fenced |
| `C2F-17-1 e2e (spawned server): the periodic recovery sweep resolves expired claims on a large history …` | spawned `node server.js` | normal entry resolves expired claims exactly once; another process's live claim completes. Characterization: it passed before the fix too |
| `C2F-17-1 regression (real SQLite): an attempt written before leases existed …` | real SQLite | the pre-lease attempt path is explicit and still resolved before any retry |

RED: unit and integration failed for the expected reasons (`a recovery sweep must not page through the whole audit history`; `no unbounded scan of the audit history`). The e2e passed. Log: `three-cycle-evidence/cycle2-final-claude-red.log`.
