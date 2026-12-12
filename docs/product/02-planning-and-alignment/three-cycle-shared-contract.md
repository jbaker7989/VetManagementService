# Three-cycle shared audit and storage contract

Status: approved integration contract for cycle 1. Constitution: .specify/memory/constitution.md.
Base: 054faa14f1ee0a96998b3c2022a1f2e3abc931a1; main is its ancestor. No original-checkout modifications are authorized.
Integration branch: jbaker7989/vetscribe-three-cycles.

## Architecture and ownership
#15 owns transactional clinical storage and audit persistence, lib/store.js, lib/backups.js, lib/jsonFile.js, new lib/auditEvents.js and storage modules, scripts/restore.js, package changes only if essential, focused storage tests and storage docs.
#16 owns server.js, lib/audit.js, lib/requestGuard.js, lib/staffOidc.js, new HTTP disclosure helpers, focused HTTP tests and route inventory.
#23 owns lib/storedRecords.js and focused duplicate-ID tests only. Never edit another lane's production files without coordination.
Codex owns plans, shared contract, integration, independent test execution and issue gates. Claude owns production implementation/fixes.
Preserve all existing APIs and OIDC behavior. No live LLM credentials or external communications are required.

## Authoritative transaction
Implement a datastore boundary capable of committing a clinical mutation and versioned event in ONE durable atomic transaction; Node24 SQLite is preferred. A port/interface must permit later managed SQL implementation without changing domain callers. If an alternative is necessary, ask before implementation.
Existing JSON is legacy migration input and compatibility export, not an alternative authoritative source after cutover. Validate import in full before accepting it; never treat malformed retained data as an empty clinic. Preserve backups/restore UX by routing authoritative recovery through the same datastore. Explicitly document crash consistency of compatibility exports and repair behavior.
Single clinic per volume remains enforced by bindClinic. Transactions must reject actor clinic mismatch. Local mode must remain usable with explicit unknown/anonymous attribution rather than invented staff identity.
BEGIN IMMEDIATE / rollback and durable sync settings must protect concurrent writes; use a finite busy timeout, deterministic request conflict errors and safe retry. No partial clinical result after failed event append.
Persist protected revisions outside general event metadata. No raw before/after in searchable audit events.
Backups must not delete authoritative audit events during ordinary snapshot/change-log rotation.

## Interface required from #15
Existing createStore and listPatients/listVisits/findPatient/upsertPatient/upsertVisit/checkReady/bindClinic/snapshot remain compatible.
Add async appendAuditEvent(input) -> committed event; async listAuditEvents(options={}) -> ordered event array; async getAuditHealth() -> safe health metadata. May add query paging in cycle 2 without changing these defaults.
appendAuditEvent validates and allowlists input; no arbitrary keys or raw secrets. Public interface is an actual durable boundary, not a logging sink.
Mutation context supports actor, initiator, reviewer, source, requestId, causationId, runId. Caller identity is trusted server context only, never user input. Stable requestId makes same-operation retry return previous result and event; same key/different normalized operation conflicts. Generate requestId when absent; callers may supply bounded server-validated idempotency tokens.
Events: schemaVersion:1, eventId (UUID), sequence (monotonic), timestamp (ISO UTC), clinicId, actor {type,id,clinicId,role}, action, target {type,id} or bounded scope, outcome success/denied/failure, requestId, causationId, optional runId/initiator/reviewer, metadata allowlist, protectedRevisionRef when applicable. Metadata includes field NAMES/counts, never values. Unknown actors are explicit.
Action names follow ^[a-z][a-z0-9_.-]{0,63}$. Required event IDs and causation IDs must survive retries/restarts. Deterministic sequence ordering supports export dedupe by eventId.
Scope may contain recordIds, count, truncated with a strict bounded maximum (100 IDs); return no unrecorded protected scope when limits exceed policy. Record collection/filter bounds with count rather than unbounded IDs where appropriate.
getAuditHealth must fail closed on unusable authority. checkReady includes durable storage validation, clinic binding, and a write capability probe without leaking paths/data.

## HTTP disclosure contract required from #16
Use dataStore.appendAuditEvent and await commit before returning protected results; event records actual disclosed scope after data selection/projection. An append failure returns generic 503 and no protected bytes. Do not rely on injected createAudit stdout logging for evidence.
Cover all existing routes plus authentication and denials with a route inventory. Capture actual read scopes, uploads, changes, permission denials, staff login/logout and staff review.
Adapters may preserve createAudit diagnostic APIs; durable methods are awaited at normal entry points. Do not duplicate mutation success events: transaction is authoritative; surrounding intent/outcome events use causation links.
History/export endpoints arrive in #19. Do not preempt that lane.
Never send credentials, contact values, raw prompt/note/document content, raw errors or protocol audit records to clients/stdout. MCP protocol remains untouched until #17.
Retain test injection seams but tests proving persistence MUST use real createStore and real HTTP/OIDC boundary.

## Integration and release gates
Merge #23 then #15 then #16, resolving API changes deliberately. #16 cannot be Done until #15 is integrated and independent tests pass.
At least THREE NEW distinct tests per item: isolated unit logic, real datastore integration, normal-entry-point end-to-end. Capture failing expected RED first with exact command and behavior, then implementation. Additional concurrency/retry/crash/outage tests are required for #15 and fail-closed/redaction tests for #16.
Existing baseline: Node v24.20.0/npm12.1.0, Docker29.10.1. npm test:139 pass/0 fail/0 skipped; npm run test:docker:18 pass/0 fail/0 skipped. Initial pre-install failure was missing openid-client and resolved by npm ci.
Codex independently executes focused suites, npm test, npm run test:docker and relevant browser tests. Preserve logs without credentials. No essential boundary may be replaced by mocks or skipped. Update issues Done only after those pass, THEN Claude independently reviews/tests edge cases; reopen/fix through Claude and rerun if needed. Commit/push cycle only after review is green; verify remote SHA; no merge.
Cycle 2: #17 and #19 depend on #15/#16 and cycle 2 bug must be reproduced from actual behavior.
Cycle 3: #18 and #21; minimal legacy classification is approved by parent: metadata/provenance only, unknown missing identity, original timestamps, rejected counts, no sensitive raw before/after. #18 remains blocked on actual approved immutable target and retention/hold/disposition policy.

