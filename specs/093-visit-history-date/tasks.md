# Tasks #93

- [ ] **T1 · AC1, AC2.** Run `test/browser/visit-history-date.browser.test.js` and reproduce the raw ID for a checked-in visit. Check the ID fallback with an undated visit.
- [ ] **T2 · AC1.** Add `test/visit-history-date-unit.test.js` for precedence, invalid and missing inputs, and locale date formatting.
- [ ] **T3 · AC1, AC2.** Add `test/visit-history-date-integration.test.js` for the patient join and timestamp contract across the HTTP and SQLite boundary.
- [ ] **T4 · AC1, AC2.** Record the failing tests in `evidence/red.log` and commit the tests with that evidence.
- [ ] **T5 · AC1, AC2.** Implement the label helper and wire it into the existing row. Run all three levels and record `evidence/green.log`.
- [ ] **T6 · AC1, AC2.** Run the targeted gates, record counts in `evidence/gates.log`, and complete the convergence check.
