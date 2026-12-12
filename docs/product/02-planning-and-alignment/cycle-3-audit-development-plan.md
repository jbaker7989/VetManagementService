# VetScribe cycle 3 detailed plan — gated, not dispatched

## Status, selected work and dependencies
This is a committed preimplementation plan only. No cycle3 Claude worker has started, no RED/implementation/GREEN is claimed, and no issue has been closed.
Selected stories: [#18 archive/integrity](https://github.com/jbaker7989/VetManagementService/issues/18), [#21 retained-history migration](https://github.com/jbaker7989/VetManagementService/issues/21).
Selected real bug: [#24 concurrent multiprocess check-in](https://github.com/jbaker7989/VetManagementService/issues/24).
#24 was reproduced by Codex against real SQLite using two Node processes: actual open visits2, expected1. Evidence: three-cycle-evidence/cycle2-assignment-race-reproduction.log.
#18 requires15 and approved retention;21requires15 and classification. Parent approved minimal legacy classification: metadata/provenance only, original timestamps, unknown missing identity, no raw sensitive before/after, rejected counts reconciled. No retention/hold/disposition approval or actual immutable archive target has been supplied.
Claude capacity is currently exhausted during cycle2 review. Preserve failed review task task_19b07da913cb/dispatchctx_fa2cae5d8fe8 and do not retry until cause changes. Cycle2 review/fix gates must pass before this cycle starts. No duplicate coordinator or quota workaround.
#20 remains open and outside six-story selection. Feature13 stays open while any child or release signoff remains.

## Acceptance criteria
18-A: runtime has only permitted append capability on an independently recoverable immutable target; committed events survive container/host replacement.
18-B: sequence, eventID and integrity verification detect gaps/duplication/alteration; missed delivery/backlog produces an observable alert with operational ownership.
18-C: approved policy explicitly defines retention per event class, holds and authorized redaction/disposition; ordinary rotation cannot delete history. No defaults are invented.
21-A: inventory retained change logs and audit exports; repeatable batches create no duplicate events.
21-B: preserve source time/provenance, unknown missing identity, coverage cutoff and gaps without invented links.
21-C: accepted/rejected/source counts reconcile, raw sensitive payloads never enter searchable history.
24-A: select/create/update open visit in one authoritative transaction across processes; simultaneous check-ins cannot create two open visits for one patient.
24-B: every committed assignment has safe evidence with trusted actor/clinic/request IDs, proper retry semantics and preserved clear/validation behavior.
24-C: normal multiprocess HTTP assignment proves one open visit, consistent response and durable audit after restart.

## Blocking product/infrastructure decisions
Before18implementation can claim compliance, record actual approved target/provider/account/container and authenticated scoped runtime/operator access, with test environment and restore destination. Do not print credential material. A local JSON/hash file is not independent immutability.
Policy approval must identify version/approver/date, event classes and durations/trigger, account closure, hold creation/release and permitted actors, redaction/disposition authorization and retained evidence. The PRD's clinic-account-lifetime default is a proposal, not approval.
Independently implementable21/24 may proceed once Claude capacity and prior-cycle gate recover, but18must remain open if the decisions are absent. Missing decisions are explicit blockers, never silently replaced with enhancement scope. Exactly three workers are intended when legitimate scope/placement is ready; do not create a fake archive success lane.

## Shared contracts and ownership to commit before dispatch
18 owns new archive transport/verification/policy modules and operator scripts/tests/docs, any archive package dependencies, and server background archive-health hook only. Use existing store.listAuditEvents/health; any checkpoint API is a small explicit storage section coordinated before edits.
21 owns new legacy-classification/import modules and CLI/tests/docs; store/authority ONLY trusted import-batch transaction method, idempotency table/migration and metadata access sections. No unrelated assignment or clinic guard changes.
24 owns lib/assignment.js, new pure assignment decision helper, store ONLY atomic assignOpenVisit method and necessary transaction-port method, plus own unit/multiprocess/HTTP tests. No migration/archive changes.
Codex owns integration/plans/independent execution/issue gates; Claude owns production code and fixes. Imports/shared-file overlaps are resolved deliberately preserving all lanes. Preserve OIDC, bound-volume guards, transactional audit and local/cloud port.
Contract drafts below must be confirmed against then-current cycle2 reviewed tree; commit final names and disjoint sections before workers start.

## Archive architecture, delivery and recovery
Archive only committed versioned metadata events with eventId and monotonic source sequence; protected revisions remain separate and never copied to general audit archive.
Transport port supports append-if-absent immutable object keyed by clinic/sequence/eventId, read-only verification and isolated operator restore; concrete implementation must use approved target's real lock/retention semantics. Runtime cannot delete/overwrite/unlock or weaken retention. Verify denied mutations using actual scoped credentials in tests; a mock promise is insufficient.
Canonical versioned serialization and per-event hash chain/manifest bind schemaVersion, clinic, sequence,eventId,payload hash and previous hash. Store signed/verified manifest where supported by approved trust model; do not claim hash-only tamper evidence against an actor who can rewrite both source and manifest.
Delivery checkpoint advances only after target durably acknowledges immutable write. Crash after archive append before checkpoint is safe: retry compares immutable existing object hash and dedupes by eventId; mismatched object/hash quarantines and alerts, never overwrites.
Archive outage preserves source authority and creates measurable pending backlog. Use bounded batches, finite retry/backoff, maximum in-flight operations, latest acknowledged sequence/count and oldest pending age. Alerts have a real operator-observable sink or configured webhook tested without unrelated communications. Health distinguishes local capture readiness from archive lag according to approved release policy; no protected payload or target secrets in probes/logs.
Recovery fetches archive through separate operator identity into isolated storage, verifies chain/sequence/eventIDs/counts/classification, reconciles source/export coverage and reports gaps before restoring searchable projection. Never restore over running clinic state. Holds/disposition follow approved authorization with own durable lifecycle events.

## Migration architecture and trusted import interface
Inventory existing backups/changes.jsonl and changes.1.jsonl plus authoritative legacy revisions and supplied exports; record source names/hashes/counts/format/cutoff without raw content in reports. Do not double-import retained-file copies and canonical legacy revisions.
Dedicated admin CLI dry-run produces counts/rejection codes/coverage summary using synthetic-safe output; apply uses a trusted store.importLegacyAuditBatch transaction. Ordinary appendAuditEvent callers cannot set server-assigned fields/timestamps/provenance.
Stable import event IDs derive from source identity/hash and row identity/position; maintain import-batch/source-row dedupe across retries/restart. Copying the same source under another filename must not duplicate accepted evidence. Duplicate source rows versus distinct identical events require explicit source-row identity rules; report ambiguity rather than invent attribution.
Map allowlisted legacy action/type/record IDs/outcome/time/known actor shape, retain original timestamp separately and distinguish importedAt. Missing identity unknown, no IP/session inference. Preserve valid prior verified identities only when evidence supports them.
Reject malformed rows/unsupported classes/timestamps/identities with bounded code counts; accepted+rejected+duplicate counts reconcile exactly to source-row count. Large input streamed/chunked with byte/row/batch caps and resumable checkpoints; invalid tails cannot silently disappear.
Sensitive before/after data stays in protected source retention; only safe field names/counts and provenance enter imported history. User approval does not authorize copying contact/notes/documents.
Define coverage cutoff: earliest comprehensive capture start, source intervals, missing ranges and legacy uncertainty; history/export projection renders imported provenance explicitly. Reconcile existing non-token legacy ID limitation from cycle1 review: fail readiness with an actionable value-free admin repair path or an explicitly approved lossless identifier mapping, never silently relabel record IDs or invent links.

## Assignment transaction and retry contract
Move read-open-visit plus create/update decision inside BEGIN IMMEDIATE via domain authority port; do not use process-local queue as cross-process proof.
Check patient existence and roster validation, then transactionally select latest nonclosed visit or create only if still absent. Explicitly define race if visit closes simultaneously: linearize selection/assignment at transaction commit and return the committed visit. A clear with no open visit still returns400.
Preserve existing reasonForVisit validation on new check-in, existing visit assignment semantics, unknown vet rejection and safe metadata. Same request/principal retry returns same result; changed operation or principal conflicts. Two different legitimate concurrent requests may update same single open visit, each with its own committed evidence.
No unprotected pretransaction decision becomes authority. Audit outage aborts assignment transaction, retry cannot create duplicate, restart observes both committed evidence and one open visit.

## Edge-case matrix and AC-test map
|Item|New unit FIRST|New real integration FIRST|New normal-entry E2E FIRST|
|---|---|---|---|
|18|canonical chain/sequence/policy validation|approved real immutable target append-only credential/lock denial, retry/outage/crash|operator CLI archive+isolated restore verifies eventIDs/counts/integrity and alerts|
|21|classification/time/provenance/redaction/count rules|actual source files + SQLite batch transaction repeat/restart/rejection counts|normal migration CLI dry-run/apply/reapply then authenticated history/export shows cutoff/provenance|
|24|pure open-visit selection/clear/validation rule|two actual writer processes reproduce race then one atomic visit|two spawned normal HTTP servers issue concurrent assignment then reopen authority and verify one open visit/evidence|
Each of the three items adds >=3 DISTINCT tests, including unit, actual project boundary integration and normal-entry E2E. Essential immutable-store/SQLite/HTTP/CLI claims cannot be skipped or mocked. Expected RED is recorded before implementation;24first test reproduces the original two-visit defect.
Additional cases: gaps/duplicate/tampered archive, object exists conflict, metadata redaction, wrong clinic, credentials denied, expired policy, hold versus disposition, full target/outage, crash after targetACK beforecheckpoint, source mutated midimport, truncated legacy lines, duplicatebatches, unknown identity, emptyinputs, largeexports, simultaneous closes/check-ins, repeated keys and audit outage.
Record exact Node/npm/Docker/browser versions, commands, pass/fail/skip counts and AC mapping. Codex independently runs focused plus npm test/npm run test:docker/QA_CHROME npm run test:browser and concrete provider checks. Existing baseline now includes cycle2 tests and must be re-established after its review fixes.

## Migration/rollback, operational ownership and completion gates
Every schema change is additive/versioned with backup, validation and reversible application rollback; never drop audit authority or provenance during rollback. Stop service before restoring canonical storage, keep DB/WAL/retained originals and verify clinic. No normal log rotation removes archive/source evidence.
Document who monitors backlog/capture failures, who restores, who approves policy and holds, and how release owner verifies recovery. Unknown owners/signoff remain explicit release blockers.
After integrated Codex gates: mark eligible18/21/24Done with evidence and update13checkboxes18/21 accurately, then fourth Claude independent review/test, reopen/fix throughClaude and rerun if needed. Final cycle commit/ordinarypush/remoteSHA verification only after review/fix gates green; if18policy/target blocked, report partial independent work and leave18/13open.
Per-story SpecKit specs009-aud-archive,010-aud-legacy,011-bug-assignment-atomic include spec/plan/tasks/clarify/checklist/analysis/converge. No checkbox or status implies tests were executed merely because this plan exists.
