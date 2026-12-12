# VetScribe cycle 1 detailed development plan

## Selection and dependency gates
Selected #15 atomic clinical changes (P0 foundation), #16 sensitive access (next dependency-ready against contract), #23 reproduced duplicate IDs bug. Parent authorized dependent parallel implementation; completion follows #23 -> #15 -> #16. #14 is already closed and prerequisite commit is integrated.
Exactly three cycles are intended: this cycle, #17/#19 plus a reproduced bug, then #18/#21 plus a reproduced bug. #20 remains outside the six-story selection and #13 stays incomplete while any child remains open.
All requirements in [shared contract](three-cycle-shared-contract.md) are normative; worker specs and Spec Kit artifacts must preserve them.

## Current behavior and problem
Clinical data is JSON with file-local locks; writeJson completes before change-log append, leaving an acknowledged storage change if subsequent append fails. Logs rotate and are not an authoritative transaction. Staff read events are stdout diagnostics and are not awaited before disclosure. Duplicate stored IDs currently pass validation (reproduction in three-cycle-evidence/cycle1-bug-reproduction.log); lookup/update chooses first matching row. Baseline source is 054faa1 and no newer remote main work exists.
Preserve original dirty checkout and its unrelated files. A one-line initial lane package-lock difference is saved at /tmp/vetscribe-initial-lock.patch and excluded from task commits.

## Acceptance criteria
15-A: mutation plus safe metadata event commit atomically; failed append leaves prior state after restart.
15-B: versioned envelope includes stable event/request/causation IDs, time, actor/clinic/action/target/outcome and protected revision reference; sensitive values never enter metadata.
15-C: simultaneous writes preserve both operations, request retry dedupes mutation/event, conflicting reuse rejects, durable event export dedupes by event ID.
15-D: validated JSON migration, readiness, backup and restore work through canonical storage; operational port keeps managed SQL migration possible.
16-A: inventory every protected route and auth/denial path; enumerate exposed record or bounded result scope.
16-B: commit disclosure event BEFORE returning protected bytes; unavailable audit fails closed with generic 503.
16-C: metadata allowlist excludes credentials, contacts, prompts, note/document bodies; actor/clinic derives from trusted identity; wrong clinic denied.
23-A: duplicate IDs rejected for patients AND visits while supported legacy unique IDs remain valid.
23-B: real file-backed store rejects duplicate collection and prevents ambiguous changes.
23-C: /health and /readyz return generic503, /livez stays healthy, repair restores readiness.

## Architecture, interfaces, migration and rollback
#15 introduces canonical durable transactional storage with a transport-independent domain API; preferred Node24 SQLite avoids an external service for local installs and has explicit later cloud adapter boundary. Use the shared event schema and append/list/health interfaces.
Import both legacy collections as one validated operation with no overwrite of pre-existing authority, retain source backups and report cutoff/provenance. All new clinical changes and associated evidence stay in one transaction. Compatibility JSON snapshots do not become authority. Crash after commit may lag a projection; startup repairs projection from authority. Do not report postcommit projection trouble as an uncommitted mutation that invites duplicate writes.
Recovery must validate snapshot and clinic identity, snapshot current authoritative state, apply recovery transaction, retain audit chain, and emit recovery evidence. Rollback requires stopping service, retaining database/WAL plus backups, exporting validated records and explicitly documenting audit coverage; do not silently point an old binary at stale JSON or delete new evidence.
#16 awaits shared durable append at HTTP and authentication boundaries and preserves diagnostic APIs. #23 adds validation at existing collection boundary. Ownership is disjoint in shared contract.

## Error paths, race conditions and abuse prevention
Exercise storage open/append/commit failure, read-only volume, full/busy storage, invalid snapshots, no legacy files, malformed partial migration, process termination before and after COMMIT, concurrent distinct requests, concurrent repeated request IDs and same ID with changed body.
No actor or clinic comes from request payload. OIDC replay/signature rejection tests remain green. Clinical source errors are generic at network boundary and private logs contain no sensitive values. Approved local anonymous mode remains explicitly attributable as unknown/anonymous.
Use bounded request IDs and counts, finite DB busy timeout, capped scope IDs and bounded scans/exports. Read disclosure records actual selected scope and outcome; avoid creating false success events on failed reads.
Sensitive audit metadata is allowlisted recursively. Never retain arbitrary args or raw error strings. Event sinks cannot block MCP stdio protocol. No retention claim is introduced in this cycle.

## Test matrix and ownership
|AC|New unit|New integration (real boundary)|New E2E (normal entry)|
|---|---|---|---|
|15-A/B|envelope/metadata validation|real DB append failure rolls mutation back|HTTP intake/assignment commits data+event|
|15-C/D|idempotency key conflict|concurrent DB writes/reopen/crash/migration|restart/restore CLI observes same committed event|
|16-A/B|scope/metadata allowlist|real store append outage prevents HTTP disclosure|machine or OIDC HTTP protected read then reopen durable history|
|16-C|secret field exclusion|clinic mismatch through durable boundary|spoofed actor cannot alter committed read event|
|23-A|duplicate patient/visit validator|file-backed checkReady on duplicate input|HTTP /readyz503 then repaired200|
Each lane must add at least three DISTINCT tests, record exact test names/AC map, expected RED command/result before implementation, green counts and limitations. Shared tests cannot satisfy all three levels by relabeling one test. Existing tests supplement new ones.
Claude develops production and test changes. Codex independently executes focused tests plus full Node and Docker suites after integration. No skipped/mocked substitute for real persistence or HTTP evidence.

## Observability and operational checks
Keep /livez process-only and /readyz fail closed for canonical datastore/clinic/audit readiness. Expose only safe status, not paths/record content. Provide operator verification/recovery commands and examples with synthetic fixtures; define safe diagnostic event IDs/counts for failed capture.
Run npm test, npm run test:docker; inspect test:browser and execute if relevant environment supports it. Log Node/npm/Docker versions and commands at three-cycle-evidence/. Baseline installed139/139 and Docker18/18; initial uninstalled dependency failure is environment setup evidence.
After Codex gates: issue evidence and Done -> independent Claude review/testing -> any Claude fixes/regression tests and Codex rerun -> final cycle report, commit and ordinary push; verify branch upstream SHA. Update #13 only for completed children.

## Spec Kit and completion evidence
Per issue use specs/003-aud-atomic, specs/004-aud-staff, specs/005-bug-duplicate-identifiers with spec.md, plan.md, tasks.md, clarify.md, checklists/requirements.md, analysis.md, converge.md.
Clarify assumptions explicitly; checklist and analysis must detect missing criteria and contract conflicts before implementation; converge records actual commands/results and residual limits after implementation. Pending gates remain unchecked.

