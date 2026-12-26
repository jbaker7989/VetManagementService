# VetScribe development plan for round 13

**Base** `origin/main` at `04b5977971d4051df1b238eb9523604bb6c25d9f`, after PR #235.

The [gap analysis](gap-analysis-2026-12-25.md) calls for alerting before a second replica and browser hardening before go-live. Round 12 supplied the alerting inputs, and the PostgreSQL migration tool and production-mode prerequisite are already complete. This batch pairs those release steps with two defects reproduced during Round 12. The PostgreSQL crash can take a replica out of service, and the approval defect can erase a terminal audit event.

| Issue | Type | Priority | Dependency or reason for selection |
| --- | --- | --- | --- |
| [#188](https://github.com/jbaker7989/VetManagementService/issues/188) SLOs, alert rules and an on-call runbook | Story | P1 | #177 and #186 complete |
| [#191](https://github.com/jbaker7989/VetManagementService/issues/191) Browser security headers | Story | P1 | Independent go-live prerequisite |
| [#211](https://github.com/jbaker7989/VetManagementService/issues/211) Require PostgreSQL for production | Story | P2 | #190 and #141 complete |
| [#234](https://github.com/jbaker7989/VetManagementService/issues/234) Handle lost PostgreSQL connections inside transactions | Bug | P1 | Reproduced against a real PostgreSQL 16 instance |
| [#232](https://github.com/jbaker7989/VetManagementService/issues/232) Recover approval expiry audit events | Bug | P2 | Reproduced on a durable SQLite authority |

#182 remains dependent on #181. #211 gives production replicas a common database requirement without waiting for that deployment work.

## Delivery workflow

1. Claude implements each issue in a separate worktree at the pinned base. Each worker reads the project constitution and creates a Spec Kit folder under `specs/<issue>-<slug>/`. Carry the GitHub acceptance criteria into `spec.md`, clarify ambiguities, write `plan.md`, list AC-mapped tests and implementation steps in `tasks.md`, and perform checklist, analysis and convergence. Record implementation choices and any unresolved criteria in `converge.md`.
2. Write each new test before its implementation. For defects, start with the original failure. Save sanitized red evidence that shows the expected failure and green evidence that records the command, adapter and pass count. Each story adds at least one unit, integration and end-to-end test. Test with synthetic records, local test services and deterministic model replays.
3. Keep shared edits localized. #234 owns PostgreSQL connection and transaction lifecycle. #232 owns the approval lifecycle and any expiry-specific storage primitives. #211 owns startup storage selection and fixtures that intentionally exercise production mode. #191 owns HTTP header wiring. #188 owns rules and runbooks, with metrics changes limited to signals needed to satisfy the issue. Keep #188's docs separate from the #211 storage cutover instructions.
4. Claude hands off a local commit and evidence. Codex independently reviews the changes, integrates #234, #232, #211, #191 and #188, and executes the acceptance checks. Send regressions to the owning Claude worker. Record whether newly found defects reproduce on the base or are introduced by this batch.

## #188 Add SLO and operational alerting

- AC1. Build rules against the existing OBS-01 scrape contract and HA-01 objectives. Cover availability and latency error budget burn, including model unavailability and low-traffic or no-data behavior. Use distinct read and mutation latency thresholds from the ADR. Define the scope of each recording rule and avoid treating routine 4xx traffic as successful work or outages when excluded from the SLI.
- AC1. Add thresholds and stable metrics or documented probe inputs for overdue approvals, failed draft jobs, archive backlog, catalog age, snapshot age, audit-chain verification, TLS certificate expiry and credential expiry. Document how operators supply expiry times from authoritative configuration or inventory. Keep credentials, path parameters and clinical identifiers out of metric labels and values. Explain how to avoid summing the same clinic-wide gauge across replicas.
- AC2. Link each rule to a specific runbook section with the first three checks. Document rule installation, the expected job and labels for any external probes, thresholds, failure behavior and a local verification command. Use existing commands for archive and audit verification and keep fixtures independent of live infrastructure.
- **Unit.** Use Prometheus rule tests for threshold boundaries, fast and slow burns, safe no-data behavior, and duplicate clinic-wide gauges.
- **Integration.** Load actual rules and their recording dependencies with `promtool` or the project-supported rule test runner, exercise representative production metric families, and verify alert links point to the three-check runbook sections.
- **End-to-end.** Scrape representative synthetic app and probe metrics through a real local evaluation stack, then verify expected alerts enter firing state and resolve after recovery. Cover the audit and expiry inputs as part of the alert test matrix.

## #191 Apply browser security headers consistently

- AC1. Apply a central response policy early enough to cover static files, API responses, auth redirects and errors. Include a CSP that blocks inline scripts and framing, `X-Content-Type-Options: nosniff`, `Referrer-Policy` and a restrictive `Permissions-Policy`. Review actual script, style, asset and network requirements, including browser flows that build markup or style at runtime. Preserve the app's existing authenticated workflows and external navigation.
- AC1. Emit HSTS only for TLS connections resolved through the existing trusted-proxy boundary. Test direct HTTP and HTTPS plus trusted and untrusted forwarded protocol. Account for the deployed TLS proxy where it owns a response instead of forwarding it.
- AC2. Assert UI, API, redirect and representative error headers over HTTP. Real headless browser coverage verifies the normal page initializes, OIDC navigation and expected requests still work, and the policy is applied without loading unapproved scripts.
- **Unit.** Verify header values and trusted TLS selection with isolated inputs.
- **Integration.** Exercise real middleware, static assets and varied response statuses over the running HTTP server.
- **End-to-end.** Serve a synthetic clinic UI with the real CSP, exercise a working interaction and assert browser policy behavior using a benign script fixture.

## #211 Require PostgreSQL in production

- AC1. Reject explicit SQLite and the implicit SQLite default in production before local storage is opened, created or changed. Use existing operating-mode and storage config parsing. Emit a stable message pointing to `npm run migrate:sqlite-to-pg` without printing a connection URL. Check normal production web boot and other production entry points that share the storage policy.
- AC2. Preserve the development, test and evaluation SQLite defaults and explicit test adapter selection. Ensure valid PostgreSQL still starts normally in production. Update configuration docs and the deprecation entry to reflect the real behavior. Keep development Compose and offline test fixtures working.
- **Unit.** Verify unset, blank, explicit SQLite, malformed and valid PostgreSQL settings in production and development.
- **Integration.** Exercise the real startup validation, storage selector and deployment configuration. Assert rejected startup leaves the test data directory untouched.
- **End-to-end.** Spawn the application with production, SQLite and valid staff identity, observe refusal, then show a production PostgreSQL process becomes ready and a development SQLite process runs.

## #234 Handle lost checked-out PostgreSQL connections

- AC1. Reproduce SQLSTATE `25P03` and an intentional test-instance backend termination while a read or write callback is between statements. Handle the checked-out client's failure from acquisition through cleanup. Reject with the existing sanitized storage-unavailable contract. Avoid racing a successful commit with disposal or leaving a callback's later rejection unhandled.
- AC2. Release or destroy the affected client exactly once and remove listeners on every path. Preserve normal rollback, stable sequence generation, and retries for established retryable transaction errors. A failed or ambiguous commit must never be presented as successful or unsafely replayed. Verify a fresh connection can serve the next transaction.
- AC3. Record fault evidence for timeout and termination, validate no partial writes and use a no-secret public HTTP error. Keep the repro constrained to the disposable PostgreSQL test service.
- **Unit.** Drive the pool and client lifecycle with a controlled client emitter, including a failure between statements, cleanup and an unaffected request.
- **Integration.** Run a real PostgreSQL 16 timeout and explicit test-backend termination with separate authorized fixture connections. Inspect persisted data and the next healthy transaction.
- **End-to-end.** Exercise an HTTP route against an instrumented disposable authority and assert sanitized failure, process survival, and a successful follow-up request.

## #232 Preserve audit evidence when expiry is interrupted

- AC1. Find expired proposals using the authority's existing time rules. Separate ineligibility for approving a proposal from durability of its expiry decision. Implement either an atomic expiry-and-terminal transaction or a durable, fenced retry record. An audit failure must remain recoverable and visible to operators. Preserve the close/settle semantics for original process handles and rows that have no recorded proposal.
- AC2. Run two sweepers against one authority, including a failed append followed by a recovered append. Record exactly one `expired` terminal with the original proposal causation link. The sweep must distinguish a failed attempt from a completed terminal. An expired proposal remains unavailable to approve or apply throughout.
- AC3. Verify restart recovery respects a pending expiry outcome rather than reclassifying it as a generic cancellation. Exercise both SQLite and PostgreSQL, including a process stopped after the claim. Preserve older pending approvals and make any persistence changes additive.
- **Unit.** Cover finalized, pending-retry and already-finalized outcomes with an explicit clock.
- **Integration.** Use the real adapters, injected audit storage failure and competing sweepers. Inspect the terminal event, record values and retriable state.
- **End-to-end.** Submit via the normal app workflow, interrupt expiry, restart and confirm exactly one durable expiry, an ineligible approval and unchanged clinical data.

## Independent validation and GitHub completion

- Run the focused unit, integration and end-to-end suites against the integrated revision. Check behavior at existing callers and the boundaries where the five changes meet. Review rule labels and gaps, proxy trust, invalid production configuration, loss of a pool connection near commit, and expiry recovery after process interruption. Verify representative tests fail without their fix.
- Run the full suite with PostgreSQL and without PostgreSQL, browser, Docker, archive, both eval replays, audit and workflow checks, and `git diff --check`. Run long local suites separately if host contention distorts timing. Record failures, retries and intentional skips. Verify checked-in rule syntax and evaluation even if the host needs a disposable Prometheus container.
- Deduplicate confirmed defects found during review and file bug stories with reproduction, impact, acceptance criteria and tests. Keep them separate from the five issues unless the finding is a regression in the current fix.
- Commit the integrated branch and validation evidence, push it to GitHub and open a pull request against `main`. Check CI on the exact pushed head and merge after it passes. Mark each acceptance criterion complete and close the five issues with the relevant test evidence after verifying the merged state. Work that cannot pass its acceptance checks stays open.

## Results

Claude completed the five implementations. Codex integrated them with `main` after Rounds 14 and 15 and validated the combined change. The final PostgreSQL run passed 1,788 tests. The earlier SQLite run passed 1,653 tests, with 43 skips. Browser, Docker, archive, clinical replay and Rx replay passed. [Independent validation and per-story evidence](../../../specs/round-13-validation/converge.md)

Review uncovered four bugs. [#236](https://github.com/jbaker7989/VetManagementService/issues/236), [#237](https://github.com/jbaker7989/VetManagementService/issues/237) and [#245](https://github.com/jbaker7989/VetManagementService/issues/245) track monitoring and operational log defects. [#238](https://github.com/jbaker7989/VetManagementService/issues/238) was fixed and closed in Round 14.
