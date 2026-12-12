# Development plan for AUD-001 S1 and SEC-002 readiness

**Scope** [#14 — Attribute staff, integrations, and system work](https://github.com/jbaker7989/VetManagementService/issues/14) and [#11 — Fail readiness for malformed clinic records](https://github.com/jbaker7989/VetManagementService/issues/11).

**Status** Issue #11 is independent and can start immediately. Issue #14 can start with identity and storage boundary design. Its production acceptance depends on named staff authentication and clinic isolation being available and verified.

## Workflow for both stories

1. Start each story from current `origin/main`, confirm its GitHub acceptance criteria, and create separate Spec Kit `spec.md`, `plan.md`, and `tasks.md` artifacts. Link the artifacts and test IDs to the story. This document is the delivery brief for both stories. Record the clarified OIDC and single-clinic-volume decisions for #14, then run checklist and analyze before implementation. [Project constitution](../../../.specify/memory/constitution.md) · [GitHub Spec Kit workflow](https://github.github.com/spec-kit/quickstart.html)
2. Write the new acceptance tests before changing production code. Record the failure each test exposes. Use synthetic data, a controlled identity fixture, and temporary storage. Each story requires at least one new unit, one integration, and one end-to-end test. The matrices below define the minimum coverage and additional edge cases.
3. Implement in independent changes so the readiness fix can be delivered while identity dependencies are resolved. Run the targeted tests, the relevant existing regression suites, and Spec Kit converge. Record the test results and remaining deployment prerequisites on each GitHub issue or pull request.

## #14 — Attribute staff, integrations, and system work

### Baseline and acceptance scope

The current server distinguishes browser and machine sessions. A browser session ID does not authenticate a staff member. A machine credential establishes a configured client identity, and the standalone MCP process uses a connection ID. The flat-file store opens one patient file and one visit file without a clinic key. The story delivers a verified actor and clinic context at these boundaries and carries it to the existing event paths. [AUD-001 feature specification](prd-durable-audit-history.md)

### Decisions to settle in Spec Kit clarify

| Decision | Working approach and release condition |
| --- | --- |
| Staff identity | **Clarification: OIDC selected.** Use one configured issuer, validate the authorization-code flow, and map the validated subject to a stable staff ID, clinic membership, and role from server-controlled configuration. Removing a subject from the mapping and restarting revokes access and clears process-local sessions. |
| Clinic isolation | Use one clinic per isolated store. Bind the web or MCP instance to that clinic using a durable marker in the physical data volume. The shared JSON paths cannot safely represent multiple clinics in one store. |
| MCP and background work | Bind production MCP to a host-configured integration ID and the volume's clinic. Bind scheduled and shutdown snapshots to a service identity and clinic from trusted configuration. |
| Legacy and local operation | Keep the no-login workflow available for approved local development with synthetic data. Treat its actor as anonymous or unknown. Require verified identity and clinic scope on protected production paths before the story is accepted for clinic use. |

### Implementation sequence

1. **Inventory the trust boundary and write the identity contract.** Map browser requests, bearer clients, standalone MCP, background jobs, agent runs, approvals and existing audit writers. Define one server-created actor context containing a stable actor ID, actor type, verified clinic ID, effective role or scope, and optional separately verified delegation. Record initiator, executor, and approving staff separately where a workflow has multiple actors. Represent unknown identity explicitly. Exclude credentials, tokens, and shared session IDs from actor identifiers.
2. **Resolve identities before routing protected work.** Map verified staff credentials to a staff identifier and current clinic membership. When using OIDC, validate the identity in the authentication layer and map issuer and subject to the stable application identity. Keep request-body actor and role fields out of trusted context. A clinic selector must resolve to a verified membership. If ingress provides the identity, enforce a private authenticated hop and reject client copies of identity headers at the trust boundary. [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) · [OWASP tenant security guidance](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html)
3. **Bind integrations, MCP, and jobs to their authorized clinic.** Extend existing registered bearer clients with server-side clinic membership and retain the stable integration ID across credential rotation. Reject ambiguous client mappings at startup. For stdio MCP, derive actor from the trusted launch or registration context. A connection ID or a tool argument alone cannot verify a person. Require an authorized service context for jobs and recovery operations. Preserve machine scopes and keep audit messages off MCP protocol stdout.
4. **Bind application sessions and pending work to actor and clinic.** Replace the shared authenticated-browser owner key in production with a key tied to the verified staff identity and clinic. Recheck authorization when the session starts or resumes, before record access, and at approval time. Give account or clinic switches a fresh application session. Keep staff-owned proposals isolated to their original session and keep shared integration review within the originating clinic. Prevent pending uploads, approvals, and delayed work from crossing an identity or clinic change.
5. **Propagate context to existing audit and change records.** Pass a snapshot of the server-resolved actor context through HTTP, MCP, job, agent, intake, and approval paths. Keep the proposal initiator visible when a different staff member approves or rejects it. Record denied requests using only identity established before the denial. Preserve readable older entries and mark legacy attribution as unknown where evidence is missing. The transactional append and durable archive are covered by later AUD-001 stories.
6. **Validate deployment configuration and rollout.** Exercise production-equivalent identity mapping with synthetic staff, service, and integration identities in two isolated clinics. A missing or invalid identity source, unavailable tenant scope, or a conflicting registration must fail closed for protected work. Verify health routes retain their current access contract. Document how existing browser sessions and integration credentials are re-established during rollout.

### TDD and edge cases

| New test | Required evidence |
| --- | --- |
| **Unit — identity resolver** | Staff, integrations, jobs, and unknown actors produce distinct contexts. Roles and clinic membership come from trusted sources. Client-provided role or actor values do not change the result. Same subject from two issuers, duplicate registration, missing role, and invalid delegation are handled explicitly. |
| **Integration — session, tenant, and approval boundaries** | Two verified clinics get isolated reads, sessions, uploads, and proposals. A logged-out, revoked, or switched account cannot resume prior pending work. Rotation preserves the registered integration ID. Approved actions record both initiator and approver. Unauthorized attempts do not produce clinical mutations or borrow another actor's identity. |
| **End-to-end — attributed workflow through production-equivalent ingress** | A registered integration submits a synthetic proposal, a verified staff reviewer decides it, and existing audit output links the correct clinic, initiator, executor, reviewer, and outcome. A second clinic cannot view or decide it. Use the normal browser and integration entry points. |
| **Additional integration — MCP and jobs** | A registered MCP process and scheduled job resolve their configured identities. Missing or ambiguous production registration refuses protected work. A valid MCP client receives valid protocol responses with auditing enabled. |
| **Additional regression — local and legacy evidence** | Synthetic no-login development remains usable under its explicit local mode. Existing history can still be read. Shared Basic authentication and connection-only evidence never become a named staff identity. |

**Completion check:** Resolve the staff and clinic dependencies before closing #14. Passing fixtures can demonstrate the implementation mechanics, but they cannot establish production attribution if the deployment still relies on shared credentials or unscoped storage.

## #11 — Fail readiness for malformed clinic records

### Baseline and acceptance scope

The reproduced patient array `[null]` passes the current outer-array check in `lib/store.js`. The patient API then returns `500` when it renders that entry. Readiness should report `503` for malformed patient or visit entries. `/livez` must continue to report process health. A fresh writable store and supported legacy records with omitted optional fields must remain ready.

### Implementation sequence

1. **Capture the defect before changing validation.** Add a failing test using a temporary JSON store with `[null]`. Assert that the desired readiness result is `503`, the body is generic, and `/livez` remains available. Repeat against visits and exercise the production readiness alias `/health`.
2. **Define the stored-record contract from supported data.** Review synthetic examples from current writes, older fixtures and restored snapshots. Require entries to be plain record objects. Specify identity fields and the types required by current consumers, including nested fields such as a present owner name that the patient view treats as text. Keep documented legacy omissions, known nullable fields, and extra persisted metadata compatible. Distinguish storage records from request-time schemas that allow partial updates or require stricter intake fields. Confirm any proposed required field against legacy fixtures before making it a readiness condition.
3. **Validate at the storage readiness boundary.** Add a shared stored-collection validator and call it for both collections within `checkReady()` after loading them through their normal locked read paths. Return unavailable on malformed rows, parse failures, or unavailable storage. Preserve existing directory and backup access checks and the existing no-store, Host, and draining behavior at the HTTP layer. Keep the check read-only and stop at the first invalid record. Do not repair, rewrite, or expose the data.
4. **Preserve probe behavior during repair and load.** Keep the bounded, coalesced readiness check. Verify the next completed probe reads repaired data and reports ready without a restart. Define and verify the existing timeout and recovery behavior under concurrent probes. Leave `/livez` independent of storage. The bug stays scoped to invalid structure and fields the current readers require. New data-reconciliation rules or automatic repair are separate work.
5. **Verify the deploy path.** Run the application's container with a temporary writable fixture volume. Exercise healthy, malformed and corrected records through the same HTTP paths production uses. Verify aliases, status, cache headers, and liveness. Keep real clinic records out of tests and error output.

### TDD and edge cases

| New test | Required evidence |
| --- | --- |
| **Unit — stored record validation** | Reject `null`, scalars, nested arrays used as rows, missing required identity fields, and incompatible types for fields that existing readers use. Include a malformed row after a valid one. Accept empty collections, supported legacy omissions, supported nullable values, and extra stored metadata. |
| **Integration — real store and Express probes** | Separate malformed patient and visit fixtures each produce `503` from `/readyz` and `/health`, with a generic uncached response. `/livez` remains `200`. Correcting the fixture restores readiness without restart. Check GET and HEAD. |
| **End-to-end — production-like Docker service** | Mount synthetic memory in a container, transition from healthy to malformed and back, and verify readiness and liveness via published HTTP or the HTTPS proxy. After repair, confirm the normal clinical read succeeds. |
| **Additional regressions — storage failures and compatibility** | A fresh writable volume with missing data files is ready. Invalid JSON, incorrect outer shape, inaccessible or read-only storage, and invalid backup paths remain unready. A valid legacy file still serves normally. |
| **Additional regression — timeout and overlap** | Concurrent probes do not start duplicate storage scans. A delayed read yields a timely `503`; after the operation settles and records are valid, the endpoint can become ready again. Control completion in the test to avoid wall-clock races. |

**Completion check:** Preserve existing release and proxy probes. Show that the synthetic case returns `503` before repair and that both readiness and normal clinical reads recover after repair. Run the Node suite and the Docker acceptance suite.
