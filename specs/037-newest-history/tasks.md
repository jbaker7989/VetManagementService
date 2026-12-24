# Tasks and AC/test map

RED commit: `e7c0e31` (tests only, on plan commit `6505c0d`). Implementation follows in the next commit. Evidence lives in `evidence/`. Toolchain: Node v24.20.0, npm 12.1.0, `npm ci` exit 0. Every test name below is NEW in #37. Existing #19 and #30 history tests remain as extra regression coverage.

| Level | File | Test (exact name prefix) | AC | RED (evidence/red-*.log) | Worker GREEN |
|---|---|---|---|---|---|
| Unit | test/audit-history-desc-unit.test.js | NH-037 unit: order is asc by default, accepts only asc/desc, and export does not accept an order | AC1, AC4 | file failed at import: `history.js` has no `createRequestGate`; no `order` support | pass |
| Unit | same | NH-037 unit: new cursors bind direction, clinic and filters; legacy v1 cursors resume ascending only | AC1, AC5 | same file RED | pass |
| Unit | same | NH-037 unit: descending cursor integer edges are safe and positions stay inside the frozen watermark | AC1, AC5 | same file RED | pass |
| Unit | same | NH-037 unit: descending scans traverse strictly below the last position inside the watermark with no duplicates or omissions | AC1, AC2, AC5 | same file RED | pass |
| Unit | same | NH-037 unit: sparse descending filters report scan progress across chunks and the scan budget, without empty-page loops | AC1, AC5 | same file RED | pass |
| Unit | same | NH-037 unit: descending scans handle empty history, exhaustion at the page limit, foreign clinics and invalid datastore order | AC1, AC5 | same file RED | pass |
| Unit | same | NH-037 unit: History queries send an explicit order for searches only and the request gate ignores stale completions | AC3, AC4 | same file RED | pass |
| Integration | test/audit-history-desc-integration.test.js | NH-037 integration: the real SQLite datastore answers bounded descending reads at or below an inclusive sequence | AC1 | RED: store ignored `order`, returned ascending rows | pass |
| Integration | same | NH-037 integration: descending HTTP pages cross chunk and scan-budget boundaries with sparse filters and identical timestamps, with no duplicates or gaps | AC1, AC5 | RED: 400 Unsupported query parameter (`order`) | pass |
| Integration | same | NH-037 integration: the read's own self-audit and concurrent appends stay outside the descending snapshot | AC2 | RED: 400 on `order` | pass |
| Integration | same | NH-037 integration: cursors from the other order, other filters, legacy descending use and another clinic are refused; invalid order is a recorded refusal | AC1, AC5 | RED: no `page.order` and no order support | pass |
| Integration | same | NH-037 integration: export keeps ascending sequence order and refuses an order parameter | AC4 | RED: its `order=desc` history precheck returned 400. The export assertions characterize behaviour that is already correct (export was unchanged) | pass |
| E2E (spawned `node server.js`) | test/audit-history-desc-e2e.test.js | NH-037 end-to-end: spawned server pages newest-first across chunk boundaries, refuses opposite-order cursors and keeps export ascending | AC1, AC2, AC4, AC5 | RED: 400 on `order` | pass |
| E2E (Chrome, real OIDC/API/SQLite) | test/browser/audit-history-order.browser.test.js | Chromium History opens newest first, offers an accessible oldest-first toggle and resets paging on order or filter changes | AC3, AC5 | RED: `failed:no toggle` | pass |
| E2E (Chrome) | same | Chromium History ignores stale completions, errors and loading updates from a previous order and cancels their fetches | AC3 | RED: `failed:A not desc` | pass |

Counts: 7 unit, 5 integration, 1 spawned-server E2E and 2 browser E2E, all new. RED: 7/7 Node tests failed (`evidence/red-node.log`) and 2/2 browser tests failed (`evidence/red-browser.log`). Focused GREEN: 13/13 (`evidence/green-node-focused.log`). Worker `npm test`: 720 pass, 0 fail (baseline 707 + 13). Worker browser suite: 27 tests (baseline 25 + 2). Run 1 had one intermittent failure in the unrelated `network.browser.test.js`, "a late upload preview cannot restore an expired session or expose confirmation". Runs 2 and 3 passed 27/27, and that test passed 4/4 in isolation (`evidence/green-browser-run*.log`). The descending SQL query plan is a primary-key range search with no sort step (`evidence/desc-query-plan.log`).

- [x] AC1: API accepts asc/desc, asc default; clinic/filter/order-bound cursor, bounded deterministic snapshot paging.
- [x] AC2: History reads and concurrent appends stay outside captured watermark.
- [x] AC3: History defaults newest first; accessible oldest toggle resets paging and ignores stale responses.
- [x] AC4: Export remains ascending and documented (`docs/security/aud-019-audit-history.md`).
- [x] AC5: Boundary paging, opposite-order refusal and cross-clinic isolation have new coverage.
- [x] Record source baseline, exact test names and log paths; unit/integration/E2E are distinct tests.
- [x] Implement and refactor only with RED-first evidence retained (RED commit precedes implementation).
- [x] Codex independent full relevant regressions (Node, browser, clinical+Rx replay, Docker, audit gate) and surrounding-code review; Claude fixes with failing regressions.
- [x] Converge requirements/plan/tasks/implementation after independent checks; no skipped failing gates or fabricated live evidence.
- [x] Commit/push, reviewable PR, verified exact-head CI/upstream SHA; update issue AC and Complete only when all gates pass.

Test-fixture corrections after RED, with no change to the asserted behaviour: two integration expectations assumed that seeded rows start at sequence 1. A store creation event already occupies sequence 1, and it is an unbound legacy event on the south volume. The expected push-down sequences and the "largest safe bound" row are now derived from the stored rows, and the south isolation check now allows `unbound_legacy` rows while still requiring that no north event appears.

Publication evidence: [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124), pushed head e1e58b4045c60bafe00223b07aeb22f3c5641c56 independently matched by ls-remote and [CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) success (audit/eval/test/docker). Final documentation head must also pass its exact-head checks before the issue is closed; final result is recorded in PR checks and issue completion evidence.
