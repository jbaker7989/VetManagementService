# AUD-001 — Durable, attributable audit history

**Status and priority** Proposed P0 gate for production with real clinic data.

**Feature tracker** [GitHub #13](https://github.com/jbaker7989/VetManagementService/issues/13)

## Outcome

An authorized clinic auditor can reconstruct who initiated material work, what happened, which record or configuration was affected, who approved it, and what the system ultimately committed or disclosed. The history remains verifiable and retrievable after application redeploys, host loss, and restore operations.

This expands SEC-002 tool logging and the rotating record change log. It delivers the roadmap's audit and history work and depends on individual staff authentication, clinic isolation, and a datastore that can commit business changes and audit events together. Existing session IDs, shared credentials, and IP addresses provide context only. Legacy history must identify the gaps in attribution and coverage. [Product roadmap](roadmap.md) · [SEC-002 security plan](../../security/prompt-injection-no-login-feature-and-stories.md)

## Coverage

| Activity | Evidence required |
| --- | --- |
| Identity and access | Staff and integration authentication outcomes, role and permission changes, credential lifecycle events, and denied access. Attribute events only when a principal is verified. |
| Clinical data access | Sensitive reads, contact reveals, list and search disclosures, exports, and bulk downloads. Capture resource IDs or a durable bounded-result reference that identifies what was disclosed. |
| Clinical changes | Create, update, assignment, intake confirmation, status change, restore and revert. Capture target and revision references, approved field-level change metadata, and the committed outcome. |
| Agent and MCP activity | Initiating actor, agent run, tool attempt and outcome, proposal, staff decision, expiry or cancellation, and resulting record change. MCP identity may identify an integration when no human delegation is verifiable. |
| Integrations and background work | Service principal, job or delivery ID, intent, attempt, result, and retries. A delivery intent is distinct from a downstream acknowledgment. |
| Audit administration | History searches and exports, retention and hold actions, archive verification and recovery, and emergency administrative access. |

The coverage inventory is an acceptance artifact. Each supported route, tool, job, and administrative entry point must identify the event it emits, its actor source, and the test that verifies it. Scope covers activity the application can observe. External actions outside its trust boundary are represented by the acknowledgments or verified events received.

## Data and durability requirements

- Use a versioned event contract containing event ID, clinic ID, server timestamp, trusted actor type and ID, effective role when applicable, source, action, target, outcome, and correlation and causation IDs. Track the human initiator, service or agent executor, and human reviewer as separate roles within a workflow.
- Capture the smallest set of fields that can reconstruct the action. Use approved redacted field changes and protected revision references. Exclude raw prompts, tool payloads, note text, uploaded documents, contact values, session credentials, and secret values from general-purpose audit history. Treat audit metadata and protected revision data as sensitive. [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Commit each successful business write and its authoritative audit event in the same transaction. When that commit fails, return a retryable error and roll back the change. Durably record the disclosure event before returning protected data. For external side effects, persist intent before dispatch, reconcile outcomes, and deduplicate retry delivery by event or operation ID. [Transactional outbox guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)
- Make audit history append-only for application users and operational roles. Preserve events in independently recoverable immutable storage with verification of integrity and completeness. Rebuild searchable projections from the authoritative history. Keep request logging, traces, and dashboards available for operations.
- Treat **permanent history** as durable evidence across deployments and ordinary log rotation. Preserve minimal event metadata for the lifetime of the clinic account by default as a product proposal. Confirm formal retention and hold behavior before launch, including any longer obligations and governed redaction, disposition, or account closure. Record authorized lifecycle actions as events and preserve permitted evidence of those actions.

## Associated stories

### S1 — Attribute staff, integrations, and system work ([#14](https://github.com/jbaker7989/VetManagementService/issues/14))

As a clinic administrator, I want each covered action tied to a verified principal.

- Resolve actor and clinic from trusted identity context. Preserve stable IDs and effective permissions as of the event. Record verified delegation explicitly.
- Differentiate people, integrations, system jobs, and unknown or unauthenticated attempts. Validate actor and tenant attribution at the web, API, and MCP boundaries.

### S2 — Commit clinical changes and audit records atomically ([#15](https://github.com/jbaker7989/VetManagementService/issues/15))

As an operator, I want every committed change to have durable audit evidence.

- Write the change and event atomically. Define the event schema and idempotency contract.
- Exercise failures before commit, after commit and before response, and during archive delivery. Confirm retried operations do not duplicate clinical changes or authoritative events.

### S3 — Capture staff activity and sensitive access ([#16](https://github.com/jbaker7989/VetManagementService/issues/16))

As a clinic administrator, I want to investigate record access, disclosure, and changes.

- Instrument all protected reads, writes, bulk views, exports, authentication outcomes, and privilege changes in the coverage inventory.
- Record disclosure before releasing protected data. Keep sensitive payloads out of events. Verify direct HTTP access as well as browser workflows.

### S4 — Trace agent, MCP, and background workflows ([#17](https://github.com/jbaker7989/VetManagementService/issues/17))

As a staff reviewer, I want to see who initiated agent or integration work and what it ultimately did.

- Correlate tool results, proposals, reviewer decisions, cancellations, jobs, external acknowledgments, and resulting changes.
- Deliver standalone MCP audit events through a dedicated sink that preserves protocol stdout. Verify the MCP client still receives valid responses when auditing is enabled.

### S5 — Archive audit events and verify integrity ([#18](https://github.com/jbaker7989/VetManagementService/issues/18))

As an operator, I want audit evidence to survive service and storage failures.

- Restrict writes, archive committed events outside the application host, and verify sequence, completeness, and integrity. Detect and alert on missing events or export backlog.
- Document and exercise approved retention, holds, authorized disposition, archive restoration, and integrity verification after restore.

### S6 — Provide tenant-scoped audit history and export ([#19](https://github.com/jbaker7989/VetManagementService/issues/19))

As authorized clinic staff, I want to find and export the history of a record, actor, or workflow.

- Require clinic-scoped permission and provide deterministic pagination and filtering by actor, action, target, time, and outcome.
- Display actor roles and uncertainty clearly. Audit history access and exports, and verify isolation across clinics.

### S7 — Migrate retained history and define the coverage cutoff ([#21](https://github.com/jbaker7989/VetManagementService/issues/21))

As a clinic administrator, I want to know what history can be trusted before the new audit system starts.

- Import retained evidence with source provenance, original timestamps, idempotent import keys, and unknown actor labels where needed.
- Reconcile imported and rejected counts and publish the coverage cutoff and gaps. Exclude sensitive legacy payloads from the new audit stream.

### S8 — Verify audit coverage and recovery before production ([#20](https://github.com/jbaker7989/VetManagementService/issues/20))

As a release owner, I want evidence that important workflows are audited and history can be recovered.

- Exercise every covered channel in a synthetic staging environment, including failures, denials, retries, and outage behavior.
- Restore history independently of the application and reconcile event IDs, counts, and integrity. Verify alert delivery and ownership. Require sign-off on the coverage inventory and retention policy before release with real clinic data.

## Sequencing

1. Deliver actor context and the transactional audit foundation alongside authentication, tenant isolation, and transactional storage.
2. Instrument web/API and agent/integration flows. Start archive delivery and reconciliation as soon as the authoritative event contract is in place.
3. Deliver history search and export, import retained evidence, and verify coverage, privacy constraints, and recovery before the clinic rollout.
