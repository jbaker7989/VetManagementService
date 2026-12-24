# Implementation plan

Read the full committed batch plan and constitution. Own: lib/auditHistory.js; lib/store.js; lib/storage/sqliteAuthority.js; lib/storage/authorityPort.js; public/app.js; public/history.js; public/index.html; test/audit-history-*.test.js; test/browser/audit-history*.browser.test.js.

1. Write at least three distinct NEW tests: unit, integration crossing real project boundary, and E2E through normal entry point. Run against baseline and record expected RED by AC.
2. Implement from tasks with bounded behavior, preserving existing interfaces except additive documented changes. Run focused GREEN and meaningful regressions; capture exact commands, counts, toolchain and SHA.
3. Commit only owned changes with evidence. Codex integrates, independently executes focused/full Node/browser/clinical+Rx replay/Docker/audit suites and reviews surrounding code; Claude fixes review defects RED first.
4. Reconcile every AC, run Spec Kit converge and publish only after gates pass. Remaining blockers must stay open.

Contract decisions: Default API asc and UI explicit desc. Legacy v1 cursors accepted only asc. New cursor order must match request. Sequence order handles clock skew. Desc exclusive bound never needs unsafe watermark+1. Preserve export and clinic authorization.

Review risks: Sparse action pushdown must progress across chunks; snapshot reads precede self-audit; stale fetch completion must not clear newer loading state.

