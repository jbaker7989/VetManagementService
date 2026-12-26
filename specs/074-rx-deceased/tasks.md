# Tasks: #74 Ask Rx refuses deceased patients

- [x] T1 Read the constitution, the round 11 plan (#74 section, "How every developer works") and issue #74.
- [x] T2 Spec, plan, tasks (this folder).
- [x] T3 Scope questions to the coordinator: the audit reason vocabularies, `isActive` in the `/api/patients`
      projection, the store prescription gap (option a), and the pinned `approval-security` assertion. All approved.
- [x] T4 RED unit, `test/rx-deceased-unit.test.js`: rule and text (AC1); Rx agent refuses with no log or session (AC2);
      revived reaches the session (AC4); audit vocabularies keep `patient_deceased` (AC1); the store error is public
      (AC5); UI `patientCanAskRx` and 409 text (AC3).
- [x] T5 RED integration, `test/rx-deceased-integration.test.js`: route 200 active / 409 inactive with no A2A rows,
      no model call, no run, audited denied (AC1, AC6); revival 200 (AC4); race defence in depth (AC2); `/api/patients`
      `isActive` with no contact fields (AC3); Ask Rx and MCP proposals refused (AC5); store rule, history, revert and
      restore, gate and chat tool on SQLite and PostgreSQL (AC5).
- [x] T6 RED e2e, `test/rx-deceased-e2e.test.js`: real sign-in, enablement gate and Rx agent; live 200 → death →
      409 with no A2A or model call → the queued prescription can't be approved → new one refused → revival 200.
- [x] T7 RED browser, `test/browser/rx-deceased.browser.test.js`: no button for a deceased patient; the stale page shows
      the 409 text (AC3, AC6).
- [x] T8 Save the failing output to `evidence/red.log`.
- [x] T9 Implement `lib/patientStatus.js`, the route, the Rx agent check, the store rule, the audit vocabularies and the UI.
- [x] T10 GREEN: new tests; `npm test` with PostgreSQL 16 (`vet-pg-r11-74`); both eval replays; `npm run test:browser`.
- [x] T11 Converge: AC → test table, results and the store gap recorded in `converge.md`.
