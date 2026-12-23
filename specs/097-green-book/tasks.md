# Tasks and acceptance mapping

- [x] Read constitution, issue, plan; perform spike and obtain coordinator ruling (AC1).
- [x] Clarify synthetic fixtures, disabled source, actual brain/tool paths.
- [x] Write/run failing unit CSV, matching and cross-check tests (AC2–4).
- [x] Write/run failing build integration and real CLI end-to-end tests (AC2/5).
- [x] Implement strict importer, reconciliation and K1 reports (AC2–5).
- [x] Expose applications and document pending owner checks (AC1/5).
- [x] Run focused tests, npm test, both eval replay suites, diff check.
- [x] Record converge and make one local coauthored commit; no push or PR.

Failing-first evidence:

- Initial `node --test test/green-book.test.js`: 12 tests, 0 passed / 12 failed.
  Eight unit tests failed on missing modules; integration tests failed on absent
  provenance/disabled metadata or expected build rejection; the CLI rejected the
  new --green-book flag. Log: /tmp/r3-97-red.log.
- Actual eCFR coverage and enabled status requirements: 14 tests, 10 passed /
  4 failed before stats implementation (one reuse fixture also needed 100 rows
  to satisfy the pre-existing DEA-only source floor). Log: /tmp/r3-97-counts-red.log.
- Conditional-approval regression: 1 test, 0 passed / 1 failed before including
  CNADA conditional approvals in new/historical unmatched detection.
  Log: /tmp/r3-97-conditional-red.log.
- Final focused suite (story, build, diff, manifest, env): 30/30 passed.
  Log: /tmp/r3-97-focused-final.log.

The story adds 15 tests: 9 unit, 5 integration (real build publication/provenance,
failures leave bytes unchanged, catalog-to-tool applications, actual skipped
counts and unknown coverage), 1 end-to-end local build/importer CLI.

Authorized scope additions: scripts/import-fda-drugs.js (msg_19c0f34fc943),
unknown historical baseline handling (msg_9e466beea4ba), commented env entries
(msg_7cb9d37d642b). Existing tests were updated for the added application field,
honest disabled-source provenance and commented environment documentation.
