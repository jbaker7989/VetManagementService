# Tasks
- [x] Write and run failing unit query/escaping, HTTP capability/paging/isolation and static tests.
- [x] Implement /api/me and history panel/entry points/downloads.
- [x] Add browser admin filtering/paging/exports and unauthorized/foreign clinic coverage.
- [x] Run npm test, npm run test:browser and npm run test:docker; record evidence.
- [x] Converge specification, tests and acceptance criteria; commit with Refs #30.

## Test mapping
- Unit: `test/audit-history-view-unit.test.js` query UTC/filter/cursor encoding (AC2/6) and HTML escaping (AC1/5).
- HTTP integration: `test/audit-history-view.test.js` capabilities (AC3), record paging/redaction/clinic isolation/read and denial audit (AC2/3/4/5).
- Static wiring: `test/audit-history-view-wiring.test.js` hidden panel and capability gates (AC1/3/6).
- Browser E2E: `test/browser/audit-history.browser.test.js` admin patient/closed-visit filters/paging/exports/foreign clinic (AC1/2/3/4/6/7), unauthorized role (AC3/7), escaping/stale/error/refusal behavior (AC5/6).
