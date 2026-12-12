# Cycle 2 independent Claude review (#17/#19/#25)

Base: integration head `7e04667` (jbaker7989/vetscribe-three-cycles). Its production tree matches the reviewed `35518e9`; the later commits change only docs and evidence. This review replaces the partial report `79699fe`. That report was written from code reading only, before a usage limit cut it short. This version reproduces each defect it lists, fixes it and reruns all the gates.
Toolchain: Node v24.20.0, Docker 29.10.1, Chrome 158.0.8127.108. No live LLM, API key, external transport or real outbound communication was used.

## Method
I read the constitution, the cycle 2 plan, the completion report, specs 006/007/008, and the code: `lib/workflowAudit.js`, `approvalGate.js`, `agentSession.js`, `tools.js`, `deliveryOutbox.js`, `auditHistory.js`, `clinicBindingGuard.js`, `store.js` (binding and idempotency), the MCP server, and `server.js` (routes and `start()`). The adversarial tests are in `test/cycle2-review.test.js`, and the real crash child is `test/helpers/c2-review-approve-crash-child.js`. They use real SQLite stores, child processes that SIGKILL themselves, the real HTTP app on a socket, and a real MCP SDK stdio client and server. Nothing essential is mocked or skipped. The model is replaced by a deterministic driver that calls the real session tools.

## Confirmed defects: expected RED, then Claude fix
RED run: `node --test test/cycle2-review.test.js` → 0/6 pass. Log: `three-cycle-evidence/cycle2-claude-review-red.log`. Each test failed on its target assertion. A first attempt at C2R-17-1 failed inside the helper (it listed the proposal before `propose` had parked it). I fixed the helper before capturing the log. C2R-17-5 failed on the status assertion. After the fix it also had to reuse the stored intent's links, because the outbox correctly refuses a retry with different links.

| Test | Issue | Defect reproduced (RED) | Fix |
|---|---|---|---|
| C2R-17-1 integration | #17 (17-A/17-C) | A process commits an approved change (`<proposalId>.apply`) and is SIGKILLed while it writes the `approved` terminal. Restart recovery then recorded **`cancelled`**, which contradicts the committed change (actual `cancelled`, expected `approved`). | `recoverInterruptedWorkflows` looks up a committed `patient/visit.create/update` under `<proposalId>.apply`. If one exists, it records `approved` (reason `restart`) with the change's reviewer and decision causation. |
| C2R-17-2 integration | #17 (17-C) | A run or proposal skipped as live was hidden behind the advanced checkpoint and never closed (`[0,0]` instead of `[1,1]`). The coordinator reproduced the same defect earlier in `cycle2-codex-recovery-checkpoint-reproduction.log`. | The checkpoint stops just before the earliest run start or proposal that was skipped as live. A third recovery closes nothing twice. |
| C2R-17-3 e2e | #17 (17-C) | `start()` checked liveness only against `lib/agentSession.js`'s workflow. HTTP turns run in a separate `turnWorkflow` inside `createApp`, and the listener accepts requests while recovery runs, so a live HTTP turn could be closed as `restart`. RED: the app exposed no liveness for its own turns or proposals. | `createApp` exposes `app.locals.isWorkflowLive` (its own turn runs and approval-gate proposals). `start()` combines it with the agent session workflow. |
| C2R-25-1 e2e | #25 (25-A), MCP hook #17 | An unconfigured MCP stdio process started on an unbound volume kept serving `Synthetic Cat` anonymously after another process bound the volume to `north`. | The MCP `traced()` runs `assertClinicConfiguration` before every call when no clinic is configured, as `server.js` does. Refusals are generic (`Clinic storage unavailable`), nothing is written, and stdout stays protocol-only. |
| C2R-17-4 unit + C2R-17-5 integration | #17 (17-C "unknown/partial explicit") | After restart recovery recorded an attempt's outcome as `unknown`, `planDelivery` reported **`failed`**, even though the side effect may have happened. | `planDelivery` keeps status `unknown` while the latest attempt is unknown. A new `openAttempts` field (attempts with no outcome at all) blocks retries. A retry after recovery is still allowed under the same per-recipient keys, and a completed operation is never sent again. Two `deepEqual` expectations in `agent-workflow-unit.test.js` gained the new `openAttempts` field. |

## Missing #17 behaviour I did not fix (cannot be waived; needs a decision)
- **An MCP run killed with SIGKILL is never closed.** Recovery owns only `chat` and `intake`. The web server cannot tell whether a concurrent MCP process is alive, and the MCP server has no lease. The shared checkpoint also moves past open MCP runs, so a later MCP-aware recovery would not find them without a per-source checkpoint. A fix needs a liveness lease or heartbeat design. **Reopen #17.**
- **Two processes can claim the same delivery attempt.** Both compute `a<n>`, and the store replays the identical attempt event to both, so both call the transport. Only the per-recipient idempotency key (`operationId:recipientId`) prevents a duplicate side effect, and only if the provider honours it. Today there is no production caller and no external provider (the inventory lists email, SMS, fax and web as unsupported). This must be solved before any real transport is wired. Residual for #17.
- The outbox has no production caller. 17-C asks for a reusable boundary and an explicit inventory, and both exist; I did not count the outbox as a delivered feature.

## Reviewed with no defect found
- #25: the guard compares the marker with the SQL authority and fails closed on a malformed, symlinked, empty or disagreeing binding, with a generic 503. `/livez` stays open. `/readyz` and every `/api` route go through `ensureClinicBinding`, which re-checks on every use when no clinic is configured. `C2R-25-1` covers MCP. Residual: the offline `scripts/restore.js` admin CLI does not use the guard (it requires filesystem access).
- #19: query keys are allowlisted and tenant selectors get a 400. The tenant comes only from the authenticated actor. The cursor binds the clinic, the filter fingerprint and a watermark no later than the last sequence, so a forged cursor can only narrow the window. Ordering is by sequence, with a progress cursor when the scan budget runs out. Limits are 10,000 events scanned and 1,000 exported, and an export over the limit gets a 413 with nothing partial. Read and export evidence is committed before any bytes, with no-store and a 503 without bytes on an audit outage. Every CSV cell is quoted, and formula leads (including full-width forms) are neutralised. The projection never copies `protectedRevisionRef` or legacy fields. As intended, null-clinic events written before binding show as `unbound_legacy` with null clinicId. I confirmed `28c37a4`'s HTTP reconstruction uses actual #17 links. **#19: no reopen.**
- Approval races: a single latch settles each proposal (approve, reject, expiry or cancel win once). An audit outage blocks the mutation. A failed terminal record withholds the saved record. The timer path does not leave unhandled rejections.

## Pre-existing residuals (not cycle 2)
- `approvalGate.approve` returns `saving failed: ${err.message}` to the model (introduced in Phase 2b, `f0a7117`). It is not closed-code and should be reviewed in a later cycle.
- #24 multiprocess assignment race (cycle 3). Legacy non-token IDs need #21 classification. #18 still needs an approved archive target and retention policy. SQLite gives local transactional durability, not independent immutability. No retention deletions are introduced.

## Gates (exact, on the fix commit's tree)
- Focused (8 cycle 2 files, including this review's tests): **41 pass / 0 fail / 0 skip**. Log: `three-cycle-evidence/cycle2-claude-review-focused.log`.
- `npm test`: **236 pass / 0 fail / 0 skip** (230 before plus the 6 new tests). Log: `cycle2-claude-review-npm-test.log`. The existing Bash 3 diagnostic is still printed.
- `npm run test:docker`: **18 pass / 0 fail / 0 skip** (Docker 29.10.1). Log: `cycle2-claude-review-docker.log`.
- `QA_CHROME=... npm run test:browser`: **10 pass / 0 fail / 0 skip** (Chrome 158.0.8127.108). Log: `cycle2-claude-review-browser.log`.
- Tested SHA: the commit that adds this report. Production files changed: `lib/workflowAudit.js`, `lib/deliveryOutbox.js`, `server.js` (liveness hook and recovery wiring only) and `agent-home/mcp/server.js`.

## Reopen mapping for Codex rerun
- **#17: reopen.** It has fixes C2R-17-1/2/3/4/5 and the open MCP SIGKILL recovery gap. The cross-process delivery claim is a residual. Rerun the focused tests, `npm test`, Docker and browser.
- **#25: reopen** for C2R-25-1 (MCP binding re-check, fixed). Rerun the #25 tests and MCP e2e.
- **#19: stays Done.** It has no defect, but rerun it because `server.js` changed.

## Follow-up: MCP crash recovery and the exclusive delivery claim (contract `0877475`)
Base `0877475`, which integrates `28ada72` as `a92b415`. The two gaps above that this review could not waive are now implemented to `cycle-2-recovery-and-delivery-contract.md`. The interface and state rules are pinned in `specs/006-aud-workflows/spec.md`, and the AC map, RED/GREEN results and limits are in `converge.md`.

What changed:
- **Storage (additive):** a `leases(kind, lease_key, owner, fence, expires_at, state)` table, with `lease_schema_version` 1. The port gains `getLease`, `putLease` and `listLeases`. `store.leaseTransaction` combines lease state and audit appends in one `BEGIN IMMEDIATE` transaction. `appendAuditEvent(input, {lease})` and mutations with `context.lease` are fenced inside the same transaction. Lease errors are `LEASE_HELD`, `LEASE_FENCED` and `LEASE_INVALID`, all with generic messages.
- **MCP:**
  - Each stdio connection's run holds a 30 s lease, with a heartbeat every TTL/3.
  - A fenced process returns a generic error and exits with code 2. It never writes under a recovered run.
  - MCP startup and the web server (at start and every `VET_RECOVERY_INTERVAL_MS`) call `recoverExpiredRuns`. It atomically claims an expired lease and records one `run_end` (`failure`, `lease_expired`) as `system/recovery`.
  - Recovery decisions never use a local PID.
- **Recovery progress** is keyed per source set (`workflow_recovery` target id `chat.intake`). MCP recovery uses leases and does not depend on any scan checkpoint.
- **Delivery:**
  - `deliver` takes the claim in one transaction: intent, the live-claim check, unknown outcomes for a dead owner's open attempts, the lease acquisition and the attempt.
  - Losing processes return `in_progress` without calling the transport.
  - The owner renews before each recipient. It records the outcome and releases the lease together, and stops (reporting `unknown`) if fenced.
  - `recoverUnknown` never marks a live claim.

RED: `test/cycle2-lease.test.js` 0/6 (`three-cycle-evidence/cycle2-lease-red.log`). It reproduced four real processes each sending every recipient twice.
GREEN on the commit that adds this section:
- Focused: 47/47 (`cycle2-lease-focused.log`).
- `npm test`: 242/242, 0 skipped (`cycle2-lease-npm-test.log`).
- Lease tests: 3 repeated runs, 6/6 each (`cycle2-lease-repeat.log`).
- Browser: 10/10 (`cycle2-lease-browser.log`).
- Docker: 18/18, 0 skipped (`cycle2-lease-docker.log`).

All six earlier review regressions (C2R-*) stay green. Two of them, and two earlier #17 tests, now wait for the injected 200 ms delivery lease before expecting `unknown`, as the contract requires.

Remaining honest risks:
- Leases assume one host clock per volume.
- Delivery is not exactly-once: a crash after the provider accepted a message causes a keyed resend.
- The outbox still has no production caller or real transport.
- MCP runs started before this change have no lease and are not auto-recovered.
- `recoverUnknown` scans all delivery events, uncapped.
- One web server per volume is still assumed for chat/intake liveness.

Reopen mapping: **#17** has the full contract implemented, so it needs a Codex rerun before it can be marked Done. **#25** is unchanged since `28ada72`; rerun its MCP guard E2E because the MCP server changed. **#19**: no change.
Process note: running the gates with npm 12 adds an `allowScripts` block to `package.json` (esbuild, fsevents, protobufjs, @google/genai). That tool side effect is not part of this change and was left out of the commit. An identical uncommitted modification from the earlier gate run was discarded when the worktree was reset to `0877475`. The coordinator should decide whether to commit it deliberately.
