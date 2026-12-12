# VetScribe cycle 2 detailed plan and shared contracts

## Selection, priority and gates
Stories: [#17 agent/MCP/background tracing](https://github.com/jbaker7989/VetManagementService/issues/17) and [#19 tenant history/export](https://github.com/jbaker7989/VetManagementService/issues/19).
Bug: [#25 missing-clinic configuration bypasses existing OIDC boundary](https://github.com/jbaker7989/VetManagementService/issues/25).
The independent cycle1 review reproduced25 as anonymous200 on a retained north-bound volume. Security/disclosure impact raises25 above the previously selected24 assignment race. #24 remains the cycle3 bug; no work is discarded and there are still exactly two stories and one bug per cycle.
#15/#16 integrated and cycle1 review fixes must independently pass before cycle2 dispatch. #19 may develop against the17 linkage contract, but cannot be Done before17 is integrated. #14 OIDC stays intact.

## Acceptance and explicit requirements
17-A: initiation, tool start/outcome, proposal, human decision and committed change share a stable runId and causation graph. Preserve initiator/executor/reviewer independently.
17-B: standalone MCP outcomes are durably captured without audit bytes on protocol stdout. Background snapshots/recovery/external intents/outcomes use configured system/integration actors.
17-C: automated synthetic scenarios cover approve/reject/expiry/cancellation, tool/agent failure, restart recovery and partial external completion. Do not fabricate delivery of external tools absent from this deployment; expose/test a reusable intent/outcome boundary and explicitly inventory unsupported transports.
19-A: only tenant-scoped audit permission can search/export; filter by time/action/record/actor/outcome and paginate deterministically with an upper sequence watermark.
19-B: return initiating actor/executor/reviewer and explicit unknown identity/legacy provenance. No raw protected revision values.
19-C: commit audit-history read/export events before any protected bytes; enforce finite query/export limits and cross-tenant isolation.
25-A: an already bound volume cannot become anonymous by omitting VET_CLINIC_ID or by mismatching clinic config.
25-B: /readyz and protected entry points fail closed with generic errors, /livez remains available, matching authenticated deployment works.
25-C: genuinely unbound local volumes preserve local anonymous use. Existing SQL authority and marker identities are compared; absent/malformed metadata must not silently erase a binding.

## Architecture and interfaces
Keep SQLite authority port and atomic event envelope from cycle1. No duplicate datastore, stdout-only evidence or request-derived trusted actor.
#17 adds a workflow audit service (new lib/workflowAudit.js) wrapping trusted run context; actor is explicit executor while initiator/reviewer flow separately. Each run/operation gets server IDs; stable child-operation IDs support retries and causation. Tool disclosure commits actual result scope BEFORE model/client receives protected data; tool start alone is insufficient.
ApprovalGate methods gain optional context as a backward-compatible final argument; approve/reject HTTP routes pass {runId, requestId, causationId:decisionEvent.eventId}. Proposal IDs are stable targets and terminal approve/reject/expire/cancel/failure events have unique action/operation keys. Claim races must settle once; rejected/expired/cancelled operations cannot mutate. Timers must record terminal failures with bounded safe diagnostics and no unhandled rejection.
Expose lifecycle cancellation/recovery methods and test actual normal entry paths; no live LLM API calls required for deterministic tool/approval/transport tests. Agent SDK integration propagates tool context from trusted getSession creation. Preserve session ownership and token expiry.
MCP stdio uses real SDK client/server processes in tests. Diagnostics stderr only; stdout contains only MCP protocol frames. Use bindClinic guards before any data access and preserve configured machine identity.
For external delivery, persist intent before side effect, commit correlated outcome afterwards, keep unresolved/partial status explicit; stable operationId dedupes retry. No invented SMTP integration; absent delivery remains declared unsupported.
#19 new lib/auditHistory.js registers /api/audit/history and /api/audit/export. Staff admin has explicit audit-read/export permission; veterinarian/staff deny by default. Machines need new registered audit-read/audit-export scopes, never ordinary read. Local anonymous mode does NOT gain audit history permission.
Queries accept validated ISO from/to, action, recordId, actorId, outcome, limit1..100, cursor. Ignore/deny tenant selectors and never accept actor/clinic authority from query or cursor. Cursor encodes validated version, last scanned sequence, initial upper watermark and filter fingerprint; never creates permission. Validate client supplied cursor bounds and clinic association. Stable ordering sequence,eventId; self-audit events after upper watermark cannot create infinite pagination.
Existing async dataStore.listAuditEvents({afterSequence,limit,action,requestId}) and getAuditHealth suffice: scan bounded chunks (<=1000), <=10000 scanned events per request, return progress cursor even when no rows match within scan budget. Filter only events matching authenticated/bound clinic; explicitly mark unknown legacy evidence. Do not silently claim first1000 is full history.
Exports JSON/CSV with max1000 matching events and <=10000 scanned per request; reject overlimit with safe guidance rather than partial/truncated success. CSV injection escaping and quoting required. Content headers/no-store and bounded serialization prevent raw error/contact leaks. Audit read/export scopes describe event IDs/counts with <=100 IDs or bounded scope summary; metadata filter NAMES only, no secrets. If audit commit fails, return503 without bytes.
#25 new lib/clinicBindingGuard.js compares expected configured clinic to both retained marker/database binding through async dataStore.getClinicBinding(); this method may inspect bindings without exposing records and does not silently bind a volume under missing config. server ensureClinicBinding invokes guard even when VET_CLINIC_ID is absent. MCP startup must reuse guard (#17 integrates hook) so missing configuration cannot bypass machine identity either. Avoid a new local-mode approval prompt.
Pinned guard interface: export async assertClinicConfiguration({dataStore, clinicId = null}) from lib/clinicBindingGuard.js; it resolves when safe and throws a generic storage/config error otherwise. Store async getClinicBinding() returns {markerClinicId, authorityClinicId, bound:boolean}; malformed/disagreeing retained identities throw. #17 imports/calls this guard before MCP bind/read. #25 owns its implementation and #17's RED may depend on it until integration. Executor for agent operations uses a stable system principal (e.g. agent), not user-provided actor types; initiating staff/integration and reviewer remain separate fields.

## Ownership and integration conflict rules
#17 owns lib/agentSession.js, lib/approvalGate.js, lib/tools.js, agent-home/mcp/server.js, lib/auditEvents.js, new workflow modules and tests; server.js ONLY streamTurn/getSession context, approve/reject context and scheduled/start/shutdown background hooks.
#19 owns new auditHistory module/tests/docs, lib/requestGuard.js new audit scope vocabulary; server.js ONLY import and registration of audit routes; lib/httpAudit.js ONLY inventory additions for new history routes. Use existing listAuditEvents/health and avoid storage production edits unless coordinator approves.
#25 owns new clinicBindingGuard module/tests and lib/store.js getClinicBinding method, server.js ONLY ensureClinicBinding/storage config block. #17 calls shared guard from MCP and must coordinate exact interface; no independent duplicate policy implementation.
Codex integrates25 ->17 ->19, resolves any overlapping server imports deliberately and retains all lanes. No worker cherry-picks other lanes without coordination. No unrelated original-checkout files.

## Migration, rollback and identity
No data destructive migration is needed for tracing/history. New event action/metadata vocabulary is additive and versioned. Existing events missing links are rendered explicitly unknown, never backfilled with invented principals. Bound-clinic guard reads existing markers/meta and blocks unsafe config rather than reassigning them.
Rollback: stop app, retain full SQLite/WAL and clinical snapshots/audit events, restore previous application only if its identity guard is equally strict; never re-enable anonymous access to bound clinics or delete new events. Record deployment gap and operational owner.
#18 immutable archive/retention approval remains a later product gate. No retention deletions, production immutability claims or API keys are introduced here.

## Edge cases and bug prevention
Exercise empty/large history; invalid filters/times/cursors/limits; equal timestamps; interleaved writes/self-audit events; actor/record not found; repeated cursor; wrong clinic/body/header spoofing; admin versus ordinary staff; machine ordinary-read denied; dropped auth config and malformed markers; copied mismatched authority.
Exercise proposal cap, session ownership, duplicate approval/rejection, expiry versus approve races, cancellation, tool throws, actor mismatch, audit outage before disclosure/mutation, commit then process death, recovery job failures and partial delivery retries. All diagnostic data is closed-code metadata; no prompts/notes/contacts/tool payloads.
Use finite busy/request timeouts, bounded scopes, scan/export caps and serialized outcomes. Never write audit content to MCP stdout. Health uses safe status; capture failures and unresolved operations have operator verification scripts/commands.

## Tests: required AC map
|Item|New unit|New real integration|New normal-entry E2E|
|---|---|---|---|
|17|run/context and terminal-state transition validation|real SQLite approval/expiry/outage/intent boundary, causal graph|real stdio MCP client/server plus normal HTTP approval/run path|
|19|filter/cursor/CSV/permission rules|real SQLite history query + capture outage/tenant scope|authenticated HTTP search/page/export sees correct linked events and self-audit|
|25|config/binding decision|actual marker+SQLite binding across reopen|spawn server missing config on bound volume, HTTP503/no records; unbound local200|
Each item adds AT LEAST THREE distinct automated tests. Write FIRST, run expected RED and capture before code; bug25 first failure must reproduce200 anonymous disclosure. Match named tests to every AC and add edge-case regressions. Essential real boundaries cannot be mocked/skipped.
Codex runs focused, npm test, npm run test:docker and QA_CHROME npm run test:browser. Record exact versions/commands/counts/log paths and limitations.

## Spec Kit and completion
Create/update specs/006-aud-workflows,007-aud-history,008-bug-clinic-config with spec.md/plan.md/tasks.md/clarify.md/checklists/requirements.md/analysis.md/converge.md. Analyze missing ACs and interfaces before implementation, converge honestly afterwards. Parent approved minimal legacy classification for21 only; do not infer retention approval.
After integrated Codex gates pass: update17/19/25 Done with evidence and parent13 child checkboxes -> fourth independent Claude review/testing -> reopen/fix through Claude and rerun if required -> commit final report and ordinary push, verify upstream SHA. #13 remains open while18/21/20 unfinished.
