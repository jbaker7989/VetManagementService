# VetScribe development plan for round 16

Base commit `397714a920df3404a85d5dd68721f232e0079c53` on `origin/main`, after PR #247. The GitHub backlog had no open pull requests when the batch was selected.

| Issue | Priority | Scope and sequencing |
| --- | --- | --- |
| [#180 HA-04](https://github.com/jbaker7989/VetManagementService/issues/180) | P1 | Replica-safe chat and intake. #178 is closed. Unblocks #181. |
| [#209 DEP-04](https://github.com/jbaker7989/VetManagementService/issues/209) | P1 | Explicit legacy JSON import. #141 is closed. Removes a startup dependency before a second replica. |
| [#196 CLN-01](https://github.com/jbaker7989/VetManagementService/issues/196) | P1 | Preserve the prescription record through voids and amendments. No dependency. |
| [#245](https://github.com/jbaker7989/VetManagementService/issues/245) | P1 | Keep patient and owner values out of operational tool logs. |
| [#236](https://github.com/jbaker7989/VetManagementService/issues/236) | P2 | Restore metrics for the configured PostgreSQL authority. Round 13's metrics collector has merged. |

The [gap analysis](gap-analysis-2026-12-25.md) puts #180 and #209 ahead of the second replica and #196 before go-live. The P0 draft gates need open upstream stories or clinician review. #145 needs a staging restore drill. #236 takes the PostgreSQL metrics interface for this round. #237 owns the separate scrape concurrency bug in the backlog.

## Workflow and ownership

1. Claude works in one isolated Orca worktree per issue based on the pinned SHA. Read `AGENTS.md`, `.specify/memory/constitution.md`, the live GitHub issue and this plan. Use synthetic records and disposable test authorities. Use deterministic replay or fixture providers for local model-dependent tests. Keep local configuration, secrets and clinical data out of logs, fixtures and commits.
2. Use Spec Kit per issue under `specs/<issue>-<slug>/`. Capture the story and numbered GitHub criteria in `spec.md`, record clarifications and the checklist, create `plan.md` and AC-linked `tasks.md`, and run the consistency analysis before implementation. Reflect decisions and verified requirements in `converge.md` after implementation.
3. Add the unit, integration and end-to-end tests before their production changes. Begin each bug story with a failing reproduction of the reported defect. Save red and green commands and excerpts with counts and explain why the red failure proves the missing behavior. Use real storage for integration and start from the normal CLI, server, browser or HTTP entry point for end-to-end tests. Run affected existing suites before handing off.
4. Each Claude developer commits locally and reports the commit, modified files, AC-to-test mapping, red and green evidence, unverified criteria, and possible follow-up bugs. Codex owns consolidation, independent verification and GitHub updates. Where work overlaps, #180 owns session, durable-state and proxy wiring, #245 owns the operational audit sink and call-site metadata, #209 owns import and bootstrap changes, #196 owns prescription operations and display, and #236 owns metrics delegation. Keep shared `server.js`, `lib/agentSession.js` and `lib/store.js` edits in their respective sections. Coordinate migration numbering before writing a new file. Reserve PostgreSQL `007` for #180 and `008` for #196 if both need schema changes.

## #180 HA-04 | Chat and intake after replica loss

- **AC1.** Replace the production turn lock with a session-scoped database lease using the existing database clock, owner/generation fence and renewal semantics. Acquire before mutating turn state, fence stale workers at writes, and release on all normal exit paths. Cover competing turns, app-clock skew, expiration and a late release. Preserve the existing busy response and validate session ownership before granting a lease.
- **AC2.** Configure affinity in the relevant load-balancer definition and route around an unavailable replica. Rebuild through the normal model-session entry point from a bounded, redacted transcript when there is no live owner. Give staff a stable recovery notice. Persist typed, approved context only and document how the next turn behaves when earlier context was redacted or incomplete.
- **AC3.** Document the transcript payload, retention window, expiry/sweep mechanism, and existing authorization and audit-read rules. Scope reads to the authenticated clinic and owned session. Cover old sessions without transcripts and bound message and byte sizes. Document how the transcript policy updates the earlier DB-001 decision to avoid persistent chat history.
- **AC4.** Run two server processes over disposable PostgreSQL and a deterministic model. Create a pending approval through the normal workflow. Stop the owning process, send the next message through routing to the surviving process, and assert the recovery message and approval viability without a duplicate turn or proposal.
- **Unit:** Lease clock, stale generation and transcript allowlist and bounds (AC1–AC3). **Integration:** Two real authority clients contend and recover across fenced turn and transcript operations (AC1–AC3). **End-to-end:** Replica loss via the normal HTTP chat/intake path and real local routing (AC2–AC4).

## #209 DEP-04 | One-time legacy JSON import

- **AC1.** Remove patient, visit and marker reads from web and MCP initialization. Preserve database clinic binding and the other readiness gates. Move legacy file discovery and its validations to `npm run migrate:legacy-json` using explicit sources and the configured destination. Reuse the import ledger, retained copies and audit. Treat retries, partial failures, mismatched clinic identity and nonempty target data explicitly. Document exit status, safe diagnostics and the operator sequence before startup.
- **AC2.** Remove tracked legacy patient and visit data in the isolated worker branch, and move synthetic example inputs into `test/fixtures`. Update fixtures or explicit import setup that relied on bootstrap seeding. Confirm the SKILL and CLI documentation point to the supported entry points. The coordinator's separate working copy contains user edits to files that this story removes on its branch.
- **Unit:** Input and destination validation, missing or mismatched records or clinic identity, and rerun decisions (AC1). **Integration:** Real authority and synthetic source files, verify persisted records, retain-once evidence, audit/ledger, rejection and retry (AC1). **End-to-end:** Normal startup against an existing authority while legacy fixtures are present and a separate run through the new npm CLI, followed by restart and record assertions (AC1–AC2).

## #196 CLN-01 | Void or amend a saved prescription

- **AC1.** Add a role-checked operation for a void or amendment with a nonblank reason. Revalidate the original prescriber and applicable sign-off policy at final commit, including different prescriber, deactivated roster and missing older identity evidence. Require the existing prescription safety/validation path for a proposed replacement. Retries must return the prior outcome without duplicating records.
- **AC2.** Preserve the original item and link a replacement. Use transactionally consistent transitions, revision/audit records and existing retention rules. Reject a stale or already superseded target and ensure parallel operations cannot make two current replacements. Test rollback and compatibility with previously saved records.
- **AC3.** Append a linked correction to the existing controlled-substance log for a controlled entry, preserving immutable earlier rows and verification through the existing supported API. Keep correction log, state transition and replacement atomic. Use synthetic examples with no medical recommendations.
- **AC4.** Show state and history in reports and the visit UI. Use the original and replacement identifiers to order or link history, render text safely, and preserve staff access boundaries. Verify exports, recovery paths and existing visit/prescription readers against the new record representation.
- **Unit:** Authorization, validation and state transitions (AC1–AC2). **Integration:** Authorized and rejected operations against real storage, concurrent/stale changes, retention and correction chain (AC1–AC3). **End-to-end:** Authorized prescriber completes the normal workflow and sees history in the visit view and report (AC1–AC4).

## #245 | Operational logs contain patient and owner values

- **AC1.** Reproduce a normal edit that emits synthetic clinical values in an operational tool event. Apply an explicit allowlist at the shared logging boundary and review chat, intake and MCP paths. Test unknown fields, nested data, unexpected types and error output. A new tool field must require a deliberate review before it can appear in the operational sink.
- **AC2.** Preserve approved tool identity and counts and useful anomaly alerts; compare captured operations with the durable workflow audit behind its existing authorization. Confirm values do not move to another operational diagnostic as a side effect.
- **Unit:** Record names, contact values, clinical text and arbitrary nested values are excluded while approved metadata remains (AC1–AC2). **Integration:** A real tool invocation emits through the shared sink and retains the authorized durable event (AC1–AC2). **End-to-end:** Run the production-shaped chat, intake and MCP paths with fixtures and check captured service output for omissions and expected events (AC1–AC2).

## #236 | Configured PostgreSQL pool and retry metrics are missing

- **AC1.** Reproduce missing families using the configured selector and PostgreSQL, then forward the adapter metrics through the lazy authority and collector. Assert pool samples, retry counters and the database source status in the normal exposition format. Check a real retry or a deterministic retry counter fixture.
- **AC2.** Use the selector's existing pool and documented lifecycle, including startup failure and a closed authority. Check SQLite, unbound or wrong-clinic, and unavailable storage behavior against the published metrics contract. Verify `0` and absent data are represented according to that contract and that no clinic, connection or credential labels appear.
- **Unit:** Configured lazy authority delegates and does not construct an extra pool (AC1–AC2). **Integration:** Real PostgreSQL selector, migrations, collector and sample assertions (AC1–AC2). **End-to-end:** Authorized scrape of the normally configured production-shaped server, with absent credential and identifier assertions (AC1–AC2).

## Independent validation, GitHub and follow-ups

- Codex inspects each diff and handoff, then integrates #245, #236, #209, #180 and #196 in that order on a new branch. Reconcile additive migrations, the normal startup path, audit privacy, and route/fixture wiring. Return regressions to the owning Claude worktree and rerun tests on the corrected integrated revision.
- Rerun all new AC-mapped tests, independently confirm representative regressions on the baseline or with a targeted local regression mutation, and test cross-story interactions. Run Node 24 `npm test` with and without `VET_PG_TEST_URL`, browser, Docker, archive, clinical and Rx replay, `node scripts/audit-gate.js`, and `git diff --check`. Check CI workflow edits with `actionlint` when applicable. Keep the original result for retries and record real skips and environmental blockers.
- Review stale lease ownership, abrupt shutdown, approval recovery, clinic isolation and retention, ordinary boot and interrupted import, prior prescription data, atomic corrections, privacy leaks and malformed or unavailable metric sources. Reproduce new defects with synthetic inputs when feasible, check for an existing issue, and file each confirmed gap with impact, expected behavior, acceptance criteria and test levels. Regressions in the batch return to the relevant worker.
- Commit and push the independently validated changes and evidence to GitHub. Open a PR against `main` and verify CI on the actual pushed SHA. Record each story's test evidence and mark criteria complete after the acceptance tests and applicable CI pass. Keep blocked stories open and document any unmet criterion. Close completed issues when GitHub verifies delivery to `main`.

## Baseline review findings

- A quarantined one-minute-old snapshot masked the latest usable snapshot, which was 48 hours old. [#248](https://github.com/jbaker7989/VetManagementService/issues/248)
- The anomaly tracker retained 1,000 session keys after every window had expired. [#249](https://github.com/jbaker7989/VetManagementService/issues/249)
- After a synthetic input changed between validation and retention, the retained copy's bytes differed from the recorded hash. This also gives #209 a case to verify against its retained-source requirement. [#250](https://github.com/jbaker7989/VetManagementService/issues/250)
- The golden replay exceeded its outer deadline in two loaded suite runs and passed in isolation. [#251](https://github.com/jbaker7989/VetManagementService/issues/251)
- A synthetic storage exception was redacted in the chat response, while the separate service error log printed its record value. [#252](https://github.com/jbaker7989/VetManagementService/issues/252)
