# Tasks for #328

- [x] Read the constitution, issue and #295 implementation. Complete the spec, clarify, plan, checklist and analyze steps.
- [ ] Verify the reported defects with production unchanged.
- [ ] **U1 (AC1, AC3).** Assert rename, failed parent sync, removal and second parent sync in order, preserving the original error.
- [ ] **U2 (AC1, AC3).** Fail the second sync and check the structured, path-free cleanup metadata.
- [ ] **I1 (AC1, AC3).** Fail the sync after actual removal following a SQLite rollback. Verify provenance, history discovery and a clean retry.
- [ ] **I2 (AC1, AC3).** Fail rollback and removal together. Verify the primary error, closed metadata and actual remaining directory.
- [ ] **E1 (AC1–AC3).** Run the operator command with a sync failure after actual removal in both output modes, then restart with stale staging.
- [ ] **E2 (AC2, AC3).** Fail removal after a competing import commits. Check nonzero exit, empty stdout and one warning, then retry with the winner's provenance intact.
- [ ] Implement shared cleanup, CLI formatting and runbook guidance.
- [ ] Run focused and adjacent suites, review the diff and record convergence in the PR.
