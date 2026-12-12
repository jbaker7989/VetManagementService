# Cycle 2 final independent Claude verification (#17 lease and claim fixes, #19, #25)

Base: integration HEAD `ee43246`. Its production tree is the same as `16426e1`, which integrates the lease follow-up `cd8fcb6` after the review fixes `28ada72`/`a92b415`. I am a fresh reviewer and did not write the lease fixes. Toolchain: Node v24.20.0, Docker 29.10.1, Chrome 158.0.8127.108. No live model, API key, real outbound transport or external communication was used.

## Method
I read `AGENTS.md`, the constitution, the cycle 2 plan, `cycle-2-recovery-and-delivery-contract.md`, the full `cycle-2-claude-review.md`, the completion report, and specs 006/007/008. I then read the code: `lib/leases.js`, `lib/store.js` (`leaseTransaction`, fenced `appendAuditEvent` and mutations), `lib/storage/sqliteAuthority.js` (the `leases` table, `listLeases`), `lib/workflowAudit.js` (`recoverExpiredRuns`, `recoverInterruptedWorkflows`), `lib/deliveryOutbox.js`, `agent-home/mcp/server.js`, `lib/clinicBindingGuard.js`, `lib/approvalGate.js` (apply/terminal) and the `server.js` recovery wiring. Before changing anything I ran the existing lease suite (6/6). Then I probed the claims through real boundaries, beyond the tests that already existed:

- **Expiry versus renew, across processes.** A real recoverer process looped `recoverExpiredRuns` while the parent started 50 ms-lease runs and renewed them at random times around expiry (40–60 ms). Result: 380 runs, 112 renewed then ended by the owner, 268 fenced and recovered by the other process, **0 violations**. Exactly one side won every race, every run has exactly one `run_end`, nothing was written after an end, and no owner end was later recovered. The script is in the session scratchpad and is not committed; the committed tests C2L integration and C2L e2e cover the same rule.
- **Pre-lease delivery attempt** (an attempt with no lease row): verified on real SQLite and committed as a regression test (below).
- A first version of the race probe hung. It opened two synchronous `node:sqlite` connections in ONE process, so one connection's `BEGIN IMMEDIATE` blocked the event loop on the busy timeout while waiting for the other. This is an artifact of the probe, not a product defect: production opens one store per process, and the committed tests use separate processes.

## Confirmed defect: expected RED, then Claude fix

### C2F-17-1 (#17): delivery recovery sweep was unbounded
The contract requires bounded sweeps with eventual progress. `server.js` runs `createDeliveryOutbox(...).recoverUnknown()` at startup and every `VET_RECOVERY_INTERVAL_MS` (default 60 s). That function did two things:
- It paged through **every** `delivery.outcome` event in the clinic and held all of their request IDs in an in-memory `Set`.
- It then paged through **every** `delivery.attempt` event.

There was no cap on events, memory or time. The `action` filter has no index, so each page also scans `audit_events` from the cursor. Cost grew with total history on every sweep, forever, on the same serialized connection that serves requests. This is a violated bounded-resource requirement, not an accepted risk. The previous review only listed it as a residual.

RED (`three-cycle-evidence/cycle2-final-claude-red.log`, `node --test test/cycle2-final-review.test.js`):
- Unit: failed with `a recovery sweep must not page through the whole audit history`.
- Integration: failed with `no unbounded scan of the audit history`. The setup was a real SQLite history of 15,000 delivery events plus 5 crashed claims and 1 live claim, all from real stalled owners.
- E2E (spawned server): passed before the fix. It is a characterization test for the normal entry point, not a TDD claim.

Fix (`lib/deliveryOutbox.js` only):
- `recoverUnknown({ actor, limit = 100, maxPasses = 10 })` is driven by the indexed lease table (`h.expired("delivery", limit)`, oldest expiry first). It never scans the audit history.
- Each claim is handled in one transaction: `h.recover` (only if still expired), at most 20 attempt pages, and an `unknown` outcome for each attempt with no outcome.
- A recovered lease is never listed again, so repeated bounded sweeps make eventual progress without duplicates.
- The bounds are validated (`limit` 1..1000, `maxPasses` 1..100).
- The equivalence is exact for leased attempts: an attempt and its lease commit together, and an outcome releases the lease. So an expired `held` delivery lease is exactly an unresolved claim.
- Attempts written before leases existed have no lease row. No production caller ever wrote one: the outbox has never had a caller. The sweep no longer sees them. `planDelivery` keeps reporting them as `unknown`, and the next `deliver()` of that operation records them unknown before any retry. That path is now pinned by a test.

GREEN: all 4 `C2F-17-1` tests pass. The integration test proves a bounded sweep reads ≤ 500 events of a 15,000-event history. Sweeps with `limit` 2 resolve 2, 2, 1, 0, 0, and the live owner in the same database is never fenced and completes `delivered`.

| Test (`test/cycle2-final-review.test.js`) | Level | Requirement |
|---|---|---|
| `C2F-17-1 unit: … bounded expired-claim pages, never a full-history scan` | unit (stub port isolates the sweep logic) | bounded passes, continuation, no duplicates, bound validation |
| `C2F-17-1 integration (real SQLite): … bounded number of events and still resolves every expired claim across sweeps` | real SQLite + real stalled owners | bound, eventual progress, live claim untouched |
| `C2F-17-1 e2e (spawned server): … periodic recovery sweep resolves expired claims on a large history …` | spawned `node server.js` | normal entry, once-only unknowns, another process's live claim completes (characterization) |
| `C2F-17-1 regression (real SQLite): an attempt written before leases existed …` | real SQLite | explicit pre-lease path, unknown before the keyed retry |

Specs updated: `specs/006-aud-workflows/spec.md` (sweep interface), `converge.md` (superseded limit and new AC map), `tasks.md`.

## Verified with no defect found
- **Persisted ownership, fencing and replay.** The owner is a fresh random UUID per acquisition, and the fence is monotonic per key. `assertHolds` checks owner, fence, `held` and `expires_at > now` inside the same `BEGIN IMMEDIATE` as the write it guards: audit appends, mutations (`ctx.lease`), intake rows, run end and delivery outcome. A replay of an already committed request returns the stored result and writes nothing. Lease rows carry no payloads. Lease errors are closed-code and generic (`LEASE_HELD`, `LEASE_FENCED`, `LEASE_INVALID`), and SQLite errors map to generic `StorageError`s.
- **Expiry versus renew.** Both sides evaluate under the write lock with one `now`. An expired lease can never be renewed, and recovery changes owner and fence, so the late holder is fenced (see the 380-race probe above). Expiry is inclusive (`expires_at <= now` is dead), and the `listLeases` predicate matches `leaseStatus`.
- **State transitions.** `held → released` (owner end, together with `run_end` or the delivery outcome), `held+expired → recovered` (recovery, together with its terminal event), and `released/recovered → held` only through a new `acquire` with fence+1. `recoverExpiredRuns` is index-driven and bounded (100 × 10), and a run that already ended is only marked recovered.
- **MCP.** Heartbeat every TTL/3. A fenced process returns a generic error, exits with code 2 and never discloses; disclosure commits only after `tool_result` is written under the lease. An unconfigured MCP process re-runs `assertClinicConfiguration` before every tool call (C2R-25-1), and the startup guard comes before bind, recovery and the run start. Stdout stays protocol-only (SDK client tests).
- **Recovery progress across sources.** The checkpoint is keyed per source set (`chat.intake`). MCP recovery depends only on leases. A skipped live run or proposal holds the checkpoint back (C2R-17-2).
- **Approval commit crash.** `<proposalId>.apply` committed before a crash is recovered as `approved`, with reviewer and causation (C2R-17-1, real SIGKILL child).
- **Multiprocess delivery claim.** Intent, live-claim check, unknown for a dead owner, `acquire` and the attempt all happen in one transaction. Four real processes produce one attempt and one send per recipient (C2L). Losing processes never call the transport.
- **Unknown/partial retry.** Unknown is durable before the retry. Only unresolved recipients are resent, under stable `operationId:recipientId` keys, and a completed operation is never resent.
- **Schema and rollback.** The `leases` table and `lease_schema_version` 1 are additive (`CREATE TABLE IF NOT EXISTS`, `INSERT OR IGNORE`). `storage_schema_version` is unchanged, and the audit append-only triggers are unchanged. Rollback keeps every event and claim; the previous application ignores the table and reopens the documented gaps.

## Provider limits versus local claim (kept distinct)
- **Local exclusive claim (verified, no defect).** At most one live owner per operation at a time. A loser never calls the transport, and a fenced owner never records an outcome.
- **Provider exactly-once (not provided, by design).** A crash after the provider accepted a message but before the outcome committed causes a keyed resend. A stalled owner whose lease expires mid-`send` may finish that one in-flight recipient call while a recovered retry resends it. It is then fenced at its next renewal and never records an outcome. Only a provider that honours `operationId:recipientId` suppresses that duplicate. No real provider is wired.

## Residual risks (explicit, not waived as defects)
- **Pre-lease MCP runs.** MCP runs started before `16426e1` have no lease row and are never auto-recovered. Their `run_start` stays without a `run_end` in history. That evidence is genuinely uncertain: the run may have ended without a record or been killed. Nothing is fabricated for them, and an operator must treat them as unknown.
- **Pre-lease delivery attempts.** As described above, they are resolved only by the next `deliver()` of that operation. None exist in any deployment, because the outbox has no production caller.
- **Legacy non-token IDs** belong to #21 (classification), not this cycle.
- **Assumptions and narrow windows.**
  - Leases assume one host clock per volume.
  - Chat/intake liveness assumes one web server per volume.
  - The clinic guard is checked before each MCP call, not inside the read transaction, which leaves a millisecond TOCTOU window if another process binds the volume at that moment (as in `server.js`).
  - Lease rows are never pruned. Queries are index-bounded; retention policy belongs to #18.
  - The periodic sweeps are not overlap-guarded, but each is now bounded and transactional, so overlap is safe.
- **Pre-existing:** `approvalGate.approve` returns `saving failed: ${err.message}` to the model.
- **Pre-existing:** the #24 assignment race belongs to cycle 3.
- **#18:** the archive/retention proposal `aud-018-archive-retention-proposal.md` remains a **draft**. It is not an approval, and nothing was provisioned.

## Gates
All gates ran on the tree of the commit that adds this report. The only production file changed is `lib/deliveryOutbox.js`. All logs are in `three-cycle-evidence/`.
- RED: `node --test test/cycle2-final-review.test.js` gave 1/3 pass (the unit and integration tests failed as expected; the e2e characterization test passed). Log: `cycle2-final-claude-red.log`. The pre-lease regression test was added after the fix as a characterization test.
- Focused (10 cycle 2 files: agent-workflow unit/integration/e2e, audit-history unit/integration/e2e, bug25, cycle2-review, cycle2-lease, cycle2-final-review): **51 pass / 0 fail / 0 skip**. Log: `cycle2-final-claude-focused.log`.
- `npm test`: **246 pass / 0 fail / 0 skip** (242 before plus 4 new). Log: `cycle2-final-claude-npm-test.log`.
- Repeat, lease plus final-review files, three runs: 10/10 each. Log: `cycle2-final-claude-repeat.log`.
- `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser`: **10 pass / 0 fail / 0 skip**. Log: `cycle2-final-claude-browser.log`.
- `npm run test:docker`: **18 pass / 0 fail / 0 skip** (Docker 29.10.1). Log: `cycle2-final-claude-docker.log`.
- `package.json` was not modified by the gate runs.
- Tested SHA: the commit that adds this report, whose parent is `ee43246`. Codex should record the integrated SHA.

## Reopen mapping
- **#17: reopen for C2F-17-1** (fixed here). It is not Done until Codex reruns focused, full Node, Docker and browser on the integrated commit. All other #17 lease and claim requirements verified.
- **#25: no new defect.** C2R-25-1 and the bug25 tests are green; rerun them with the gates.
- **#19: no defect.** It stays Done; rerun with the gates.
- Cycle 3 stories #18/#21/#24 were not touched.
