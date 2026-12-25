# Converge: #134 DB-01

## Acceptance review

- AC1: All 35 existing transaction operations return promises. A declared operation inventory and the shared suite reject missing coverage. Every base-branch transaction call in store.js awaits its result, including projection, migration, request replay, prescription lookups, catalog maps, import maps and lease handles. clinicBindingGuard.js already awaits its store boundary and has no direct authority operations, so it needed no edit.
- AC2: SQLite writes retain BEGIN IMMEDIATE across awaited work and commit only afterward. Throws roll back, including throws after yielding. Crash hooks retain their before/after commit semantics; hooks may also return promises.
- AC3: One in-process queue holds the connection for each transaction and lifecycle operation. AsyncLocalStorage detects nested authority calls, including read, probe and close, and rejects promptly. Handles reject use after their callback returns. The internal readiness projection seam is restricted to opening.
- AC4: Adapter-neutral contracts exercise all operation families, concurrent writes and reads, request idempotency, paging in both directions, append-only protections on all five protected tables, leases and recovered-owner fencing, both chain heads, catalog flags/acks and crash hooks. The root test entry includes them in npm test. SQLite-specific corruption probes and fixture setup stay in its factory, so PostgreSQL can register the same suite.
- AC5: All suites required for the changed files pass; details follow.

## Deviations and decisions

The coordinator explicitly approved edits to lib/workflowAudit.js and lib/deliveryOutbox.js and their leaseTransaction consumer tests in msg_b01dcf4fa6e2. Their handle operations became async when store.js crossed the port, so awaiting them is necessary to preserve fencing, audit ordering and atomicity; no domain decisions changed. The shared contract includes the requested recovered-owner refusal test.

No UI, routes, environment variables, SQL schema or prompt text changed. K1–K3 and K5 remain owned by the parallel stories; the coordinator must convert new #54 transaction methods/call sites and add their coverage when merging this branch last.

## Verification

Failing-first logs: evidence/red.log, evidence/red-system.log and evidence/red-unit.log. Focused new coverage: 18 passed, 0 failed (evidence/contract-green.log). Clinical replay: 36/36, capture and safety 100%; Rx replay: 24/24, all metric thresholds passed. Archive: 16/16 passed, using the local Docker fixture.

The first full npm test run had only a new-test fixture error: the helper set Host to clinic.test while the app was in local loopback mode. Correcting Host and Origin fixed it. A subsequent full run under host load above 360 hit existing short-timing delivery and archive-lock tests; both passed on focused rerun without product changes. The complete suite then passed with bounded file concurrency: `npm test -- --test-concurrency=4`, 976 tests, 975 passed, 0 failed, 1 existing TODO (evidence/npm-test.log). The default-concurrency run had 973 passed, 2 timing failures and the same TODO; the focused rerun of both timing tests passed (evidence/timing-recheck.log). No test assertions or product behavior were relaxed.

Browser tests are not required by the worker plan because no UI changed. The coordinator owns the full Docker rehearsal at integration; archive verification here already ran its Docker provider fixture successfully.

## Changed files

- Port and adapter: lib/storage/authorityPort.js, lib/storage/sqliteAuthority.js.
- Async domain call sites: lib/store.js, lib/workflowAudit.js, lib/deliveryOutbox.js.
- Existing direct lease-handle tests: test/agent-workflow-integration.test.js, test/audit-history-desc-integration.test.js, test/cycle2-final-review.test.js, test/cycle2-lease.test.js.
- New coverage: test/async-authority-unit.test.js, test/async-authority-e2e.test.js, test/storage-contract.test.js, test/storage-contract/authority.test.js, test/storage-contract/sqlite.test.js, test/storage-contract/sqliteFactory.js.
- Spec Kit records: spec.md, plan.md, tasks.md, converge.md and evidence logs in this folder.

## Completion

No story implementation is left undone. Browser work was not in scope; the coordinator runs the full Docker rehearsal and final merged suites. The existing TODO remains a baseline test, not an added exemption.
