# Tasks: #88

- [x] T1 Spec, plan and tasks (this folder); coordinator approval for `lib/store.js` (msg_6c1be05eb243).
- [x] T2 RED unit: `test/bulk-upload-diff-unit.test.js` (AC1, AC2, AC3 duplicates and subset rule, store `match`).
- [x] T3 RED integration: `test/bulk-upload-diff-integration.test.js` (AC3 race, SQLite and PostgreSQL; no `match` = unchanged).
- [x] T4 RED end-to-end: `test/bulk-upload-diff-e2e.test.js` (AC1–AC3 over HTTP).
- [x] T5 RED browser: `test/browser/bulk-upload-diff.browser.test.js` (AC1/AC2 UI).
- [x] T6 Save the failing output to `evidence/red.log`.
- [x] T7 `lib/store.js`: `patientMatches`, `baseVersion.match`, the in-transaction check.
- [x] T8 `lib/intake.js`: diff, high-risk, refusal, duplicates, re-plan at confirm.
- [x] T9 `server.js`: `checkedRows` on confirm.
- [x] T10 `public/app.js`, `public/index.html`: diff table, tick boxes, skipped rows.
- [x] T11 Update `test/intake.test.js` for the new preview shape.
- [x] T12 GREEN: `npm test` with PostgreSQL 16, both eval replays, `npm run test:browser`; record in `converge.md`.
