# Cycle 1 independent Claude review (#15, #16, #23)

Reviewer: fourth Claude worker (Orca task_cd57b85a2a3f). The review ran after the three development lanes settled and after Codex's gates and the issue Done updates.
Review base: integration branch `jbaker7989/vetscribe-three-cycles` at `f8b60740df3a70b32475a62ac5ff035754b72c25`.
Tested SHA: `d17f254588ea2babd1b9688d4d5164c50a602014`. This is the review-fix commit. All gate logs below ran on exactly this tree. The only later commit adds this report.
Environment: Node v24.20.0, npm 12.1.0, Docker 29.10.1, Google Chrome (system install), macOS.
Constitution, [cycle plan](cycle-1-audit-development-plan.md), [shared contract](three-cycle-shared-contract.md) and the [pre-review completion report](cycle-1-completion-report.md) were read first.

## Verdict

**Green with the two fixes in this review, provided Codex reruns the gates.** The review found two real in-scope defects that Codex's gates missed. Both are now reproduced RED, fixed and covered by regression tests:

| ID | Issue | Severity | Status |
|---|---|---|---|
| F-1 | #16 (16-B/16-C staff review evidence) | High (audit integrity) | Fixed in this review. Reopen #16 for the Codex rerun. |
| F-2 | #15 (15-C concurrent processes, finite busy timeout) | Medium (availability, fails closed) | Fixed in this review. Reopen #15 for the Codex rerun. |
| R-3 | #23 × #16 legacy IDs (cycle 3 candidate) | Medium (availability, fails closed) | Reproduced and documented. Not fixed because it needs a policy decision. |
| R-4 | Pre-existing deployment boundary | Medium (configuration risk) | Reproduced and documented. Predates cycle 1. |
| Bug24 | Multiprocess assignment check-in race | Known | Existing residual, planned for cycle 2. Not fixed here. |

#23 has no new defect, and its acceptance criteria are met.

## Method

I read the full integrated production diff from `054faa1` to `f8b6074`: `lib/store.js`, `lib/storage/*`, `lib/auditEvents.js`, `lib/httpAudit.js`, `server.js`, `lib/requestGuard.js`, `lib/staffOidc.js`, `lib/storedRecords.js`, `lib/backups.js` and `scripts/restore.js`. I then exercised each risk named in the brief through the real boundaries:

- the real `createStore` SQLite file,
- real HTTP sockets through `createApp`,
- real separate Node processes (`test/helpers/review-child.js`),
- direct read-only inspection of the SQLite file.

No mocks stand in for persistence. The focused suite was rerun independently before I made any change (`46 pass / 0 fail / 0 skipped`, same as Codex).

## Findings

### F-1 (#16): a failed or vanished approval left only a "success" decision in the durable history (FIXED)

- **Root cause.** `POST /api/actions/:id/{approve,reject}` commits `approval_<decision>` with outcome `success` before it applies the decision. When applying then threw, or the action had gone, the route recorded the failure under the *same* `requestId` and the *same* action. `appendAuditEvent` dedupes on `(requestId, action)`, which #15 deliberately pins in `storage-authority.test.js`. So the failure was refused as `REQUEST_CONFLICT` and only a diagnostic line was logged (`audit: durable append failed for approval_approve`). The durable history then showed a successful staff approval for a change that never happened.
- **Why Codex's gates missed it.** The existing route test (`http-disclosure.test.js`) uses a controlled store with no request dedupe. No real-store test covered a failed apply.
- **RED.** Two real-store, real-HTTP tests failed with `actual: ['success'] expected: ['success','failure']`. Log: `three-cycle-evidence/cycle1-claude-review-red.log`.
- **Fix** (`server.js`, plus the route inventory in `lib/httpAudit.js`). The outcome of carrying out a decision is now its own durable action, `approval_apply` (outcome `failure`, reason `error` or `not_found`). It keeps the same HTTP `requestId`, so a query by request still finds both events. Its `causationId` is the decision event's `eventId`. The #15 dedupe semantics are unchanged.
- **Regression tests.**
  - `review #16 integration: a failed approval is durably recorded as a failure after its decision event`
  - `review #16 integration: an approval that is gone by the time it is applied records not_found durably`

### F-2 (#15): concurrent first opens of a fresh volume failed in the losing processes (FIXED)

- **Root cause.** `configure()` runs `PRAGMA journal_mode = WAL`. On a database that is not yet in WAL mode, this needs an exclusive lock, and SQLite returns `SQLITE_BUSY` at once without running the 5 s busy handler. Any process opening the volume while another process was still creating the database failed with `STORAGE_UNAVAILABLE`. This happens, for example, when the web server, MCP server or recovery CLI start together on a new volume.
- **Impact.** Data integrity held: exactly one import and one migration event. The failing open also retried on the next call. But the first requests or tool calls failed, which contradicts the finite busy-timeout and safe-retry contract.
- **RED.**
  - Deterministic test: another process holds a write lock on the brand-new database, and the open fails in 0 ms with `database is locked`.
  - Stress loop: 7 of 10 rounds of 4 concurrent processes failed.
  - Log: `cycle1-claude-review-open-race-red.log`.
- **Fix** (`lib/storage/sqliteAuthority.js`). `configure` is now async. It retries the WAL switch within the same `BUSY_TIMEOUT_MS` deadline. A busy error that outlasts the deadline maps to `STORAGE_BUSY` (still a generic 503) instead of `STORAGE_UNAVAILABLE`.
- **GREEN.** Both tests pass, and 0 of 20 stress rounds fail (`cycle1-claude-review-open-race-green.log`).
- **Regression tests.**
  - `review #15 integration: concurrent first opens from separate processes import legacy JSON exactly once`
  - `review #15 integration: opening while another process is creating the database waits instead of failing`

### R-3 (cycle 3 candidate): a legacy ID that is unique but not a token makes the whole patient list unavailable while `/readyz` is 200

- **Behaviour.** #23 correctly accepts any unique non-empty legacy ID, for example `"legacy patient 7"`. The audit scope and target only accept tokens (`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`). When one imported patient has such an ID:
  - `GET /api/patients` returns a generic 503 for **every** page that contains it. That record's contact read returns 503 too.
  - `store.upsertPatient` on that record fails with `AUDIT_INVALID`.
  - Visits pointing at it still work.
  - `/readyz` stays 200.
- **What is safe.** It fails closed: no protected bytes and no false success event. `review #16 e2e: a legacy ID the audit scope cannot name fails closed without disclosing the page` asserts this.
- **What is wrong.** Readiness hides an availability failure, and the record cannot be repaired through the product.
- **Reproduction.** Log: `cycle1-claude-review-r3-legacy-id-reproduction.log`. Script: `cycle1-claude-review-scripts/r3.mjs`.
- **Why it is not fixed here.** The fix needs a policy choice. One option is to reject non-token IDs at import, so readiness turns 503 with a repair path like #23. The other is to classify and remap legacy IDs with provenance. This fits cycle 3's #21 legacy classification work. It is not a cycle 1 regression of an acceptance criterion: 23-A's "supported legacy IDs" are the tested token-shaped forms.

### R-4 (pre-existing risk): a clinic-bound volume can be served anonymously by restarting without `VET_CLINIC_ID`

- **Behaviour.** Once a volume is bound to `north` (OIDC deployment), a server restarted without `VET_CLINIC_ID` skips `bindClinic` and staff OIDC. It serves `GET /api/patients` with 200 to anonymous browser requests.
- **Audit evidence is honest.** The events record actor `anonymous` and clinic `north`.
- **This predates cycle 1.** The baseline `054faa1` used the same `if (!identity.clinicId)` gate. #15 now records `clinic_id` in the authority, so the server *could* refuse an unconfigured start on a bound volume.
- **Reproduction.** Log: `cycle1-claude-review-r4-unbound-server-reproduction.log`. Script: `cycle1-claude-review-scripts/bound.mjs`.
- **Recommendation.** Make this a deployment-hardening item for cycle 3, or an explicit operator decision. Local anonymous mode on an *unbound* volume must remain usable.

### Bug24 (existing residual, cycle 2)

- The process-local queue in `lib/assignment.js:17-23` serializes check-ins only within one process. The open-visit read and the create run in separate transactions.
- Two processes can therefore both create an open visit. Codex reproduced this in `cycle2-assignment-race-reproduction.log`. I confirmed the root cause by code review.
- It is planned for cycle 2 with #17 and #19, and was deliberately not fixed here.

### Observations (no defect claimed, recorded for later cycles)

- **`listAuditEvents()` with no options returns at most the first 1000 events.** Nothing in the result signals the cut. The CLI export pages correctly. #19 history and export must page and must not rely on the default.
- **The `requests` replay table keeps the full resulting record for every mutation, indefinitely.** It is protected storage, like the revisions table, and never searchable metadata. Retention and disposition belong to #18.
- **Changes applied through approval are not causally linked to the decision.** They carry the reviewer, but the store generates their `requestId`, and `causationId` does not point at the `approval_approve` event. The completion report already assigns decision-to-mutation causation to #17.
- **`HEAD` on a disclosure route records a disclosure event without sending a body.** This over-records and is safe.
- **Restore accepts a snapshot that has no `clinicId`.** These are legacy or pre-binding snapshots. A hand-edited snapshot could strip the field. Restore is an admin-only CLI, so the risk is low.
- **SQLite is not production immutability.** The append-only triggers on `audit_events` stop accidental UPDATE or DELETE through the application. Anyone with write access to the volume file can drop the triggers or rewrite the file. WAL with `synchronous=FULL` gives local transactional durability, not tamper evidence. An immutable target is #18, which stays blocked on an approved target and policy.
- **The #15 unit RED was a weak failure.** The original #15 RED log fails `test/audit-events.test.js` with `ERR_MODULE_NOT_FOUND`, because the module was new. The bug-first integration test reproduced the real defect (`'After' !== 'Before'`). #16's and #23's REDs fail on behaviour assertions.

## Acceptance criteria reconciliation

Tests named "review …" are new in `test/cycle1-review.test.js`. All other tests are existing lane tests, which I reran.

### #15 atomic clinical changes

| AC | Unit | Integration (real boundary) | E2E (normal entry) | Review result |
|---|---|---|---|---|
| 15-A mutation and event atomic; failed append leaves prior state after restart | `#15 unit 15-B: buildAuditEvent …` | `15-A RED reproduction …`, `15-A: a real audit-table insert failure rolls … back across restart`, `15-A/C/D: process termination before and after COMMIT …` | `#15 e2e 15-A/B/C: HTTP assignment commits visit and event together …` | Met. Crash windows were reviewed in `runWrite` and `project`. A projection failure after commit is never reported as a failed mutation. |
| 15-B versioned envelope, allowlisted metadata, protected revision ref | `#15 unit 15-B` (×3), `15-B/C changed field names …` | `15-B: committed mutation event is allowlisted …`, `15-B: public appendAuditEvent is a durable boundary …` | `#15 e2e 15-A/B: HTTP structured upload confirm …`; **review**: `real HTTP flows leave no contact, clinical, name or prompt values in stored audit events` | Met. A direct scan of `audit_events` after upload, contact, list, chat, assignment and approval found no values. Protected revisions hold them. |
| 15-C concurrency, retry dedupe, conflict, export dedupe | `15-C regression: operation fingerprints bind trusted principals …` | `15-C: concurrent writers in separate processes …`, `15-C: request retries dedupe …`, `15-B/C regression: request replay is bound …`; **review**: `concurrent cross-process audit appends with one request ID commit one event`, **F-2** tests | `#15 e2e 15-A/B/C` (restart and CLI export see the same event) | Met **after F-2**. Replay identity is validated before replay: wrong clinic gets 403, a changed principal gets 409. |
| 15-D validated migration, readiness, backup and restore through the authority | (validator shared with #23) | `15-D: validated legacy migration imports once …`, `15-D: malformed or partial legacy input fails closed …`; **review**: concurrent first-open import-once | `#15 e2e 15-D: CLI restore and revert …` | Met. The authority marker makes a missing database fail closed instead of re-importing stale JSON. |

Original expected RED is in `specs/003-aud-atomic/evidence/red.log`: 17 failing, 0 pass, including `'After' !== 'Before'`. The replay RED is in `red-replay-principal.log`. Limitations: one clinic per volume, no managed SQL adapter yet, and local SQLite only (see above).

### #16 sensitive access audit

| AC | Unit | Integration (real boundary) | E2E (normal entry) | Review result |
|---|---|---|---|---|
| 16-A route inventory and bounded scope | `AUD-016 unit: every registered HTTP route is in the documented route inventory …`, `… disclosure scope and pages are bounded …`, `UI unit: collectPages …` | `AUD-016 integration: rejected requests and contact misses persist …` | `AUD-016 end-to-end: machine reads are bounded to 100 recorded rows per page …`, browser 105-patient paging; **review**: `pagination boundaries disclose exactly the recorded scope and refuse malformed offsets` | Met. The inventory now also lists `approval_apply`. |
| 16-B event commits before bytes; outage returns a generic 503 | `AUD-016 unit: durable recorder awaits the datastore …` | `AUD-016 integration: a real datastore audit outage blocks disclosure …`; **review F-1** tests | `AUD-016 end-to-end: OIDC staff reads are durably attributed …` | Met **after F-1**: a review's failure outcome is durable. |
| 16-C allowlist, trusted identity, wrong clinic denied | `AUD-016 unit: audit input allowlists metadata recursively …` | `AUD-016 integration: authentication and permission denials persist … trusted identity only` | OIDC E2E above; **review**: `client-supplied actor, clinic and request IDs cannot alter the committed mutation event`, and the stored-event redaction scan | Met. Body and header claims of actor, clinic, `X-Request-Id` and `Idempotency-Key` never reach the event, and a repeated request is a new operation. |

Original expected RED is in `specs/004-aud-staff/evidence/red.log` (9 failing, 0 pass) and `followup-red.log`. Out of scope as documented: per-tool scope of agent turns and MCP (#17), history and export endpoints (#19), and process-local OIDC sessions.

### #23 duplicate identifiers

| AC | Unit | Integration | E2E | Review result |
|---|---|---|---|---|
| 23-A duplicates rejected for patients and visits, unique legacy IDs valid | `#23 unit: validator rejects duplicate …` | — | — | Met. See R-3 for a downstream interaction with non-token legacy IDs. |
| 23-B real file-backed store rejects duplicates | — | `#23 integration: real file-backed checkReady rejects duplicates …` | — | Met. The legacy importer also refuses duplicates before creating the authority. |
| 23-C readiness 503, liveness 200, repair restores | — | — | `#23 e2e: node server.js reports /readyz and /health 503 …` | Met. |

Original expected RED is in `three-cycle-evidence/cycle1-bug23-red.log`: 5 failing, 0 pass, `actual: undefined`, so duplicates were accepted.

## Review tests added (9, all through real boundaries)

| Test | Level | AC |
|---|---|---|
| failed approval durably recorded as failure (F-1) | integration (real store + HTTP) | 16-B/C |
| vanished approval records not_found (F-1) | integration | 16-B/C |
| concurrent first opens import exactly once (F-2) | integration (4 real processes) | 15-C/D |
| opening while another process creates the database waits (F-2) | integration (real process lock) | 15-C |
| concurrent cross-process audit appends with one request ID commit once | integration (4 real processes) | 15-C |
| real HTTP flows leave no values in stored audit events | e2e (HTTP + SQLite file scan) | 15-B, 16-C |
| pagination boundaries and malformed offsets | e2e (HTTP) | 16-A |
| client-supplied identity and request IDs cannot alter events | e2e (HTTP) | 16-C, 15-C |
| non-token legacy ID fails closed without disclosure (R-3 safety) | e2e (HTTP) | 16-B, 23-A |

The F-1 and F-2 fixes are small. The existing unit tests for the route inventory and the store error mapping cover their isolated logic, and these regression tests cover the behaviour.

## Gate results on the tested SHA (exact counts)

| Command | Result | Log (`three-cycle-evidence/`) |
|---|---|---|
| `node --test test/cycle1-review.test.js` **before** the fixes | F-1: 0 pass / 2 fail | `cycle1-claude-review-red.log` |
| `node --test --test-name-pattern='review #15' test/cycle1-review.test.js` **before** the F-2 fix, plus the stress loop | 1 pass / 2 fail; 7/10 rounds fail | `cycle1-claude-review-open-race-red.log` |
| Stress loop after the fix (20 rounds × 4 processes) | 0/20 rounds fail | `cycle1-claude-review-open-race-green.log` |
| Focused: the 8 lane files + `test/cycle1-review.test.js` | **55 pass, 0 fail, 0 skipped, 0 todo** | `cycle1-claude-review-focused.log` |
| `npm test` | **195 pass, 0 fail, 0 skipped** (186 before review + 9 new) | `cycle1-claude-review-node.log` |
| `QA_CHROME=… npm run test:browser` | **10 pass, 0 fail, 0 skipped** | `cycle1-claude-review-browser.log` |
| `npm run test:docker` | **18 pass, 0 fail, 0 skipped** (rerun after a log-capture mistake; see note) | `cycle1-claude-review-docker.log` |
| `git diff --check` | clean | — |

The first Docker run also passed 18/18, but its log file was replaced mid-run by my path-sanitizing step. Docker was rerun on the same tree for the complete log shown. The pre-existing Bash 3 diagnostic noted in the completion report is still an environment limitation; it skips nothing. Logs replace local paths with placeholders and contain only synthetic data.

## Issue mapping for reopening and Codex rerun

- **#16 → reopen.** F-1 changed `server.js` (approve and reject routes) and `lib/httpAudit.js` (`ROUTE_INVENTORY`).
- **#15 → reopen.** F-2 changed `lib/storage/sqliteAuthority.js` (`configure` and the open error mapping).
- **#23 → stays Done.** It has no changes.
- **Codex rerun.** Rerun the focused set including `test/cycle1-review.test.js`, then `npm test`, `npm run test:docker` and `npm run test:browser` on the tested SHA. After that, #15 and #16 can return to Done and the final cycle report, commit, push and SHA verification can proceed.
- **For the coordinator.**
  - R-3: cycle 3 with #21 legacy classification.
  - R-4: a cycle 3 or deployment-hardening decision.
  - Bug24: stays in cycle 2.
  - Later cycles also take the boundaries listed under Observations: #17 causation, #19 paging and the default cap, #18 retention and immutability.

No #17, #19, #18 or #21 work was implemented. Nothing was pushed or merged, and no issue was changed.
