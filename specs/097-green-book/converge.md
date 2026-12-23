# Convergence: #97

Implemented and validated the coordinator-approved provisional importer. This
does not claim completion of the unavailable real-edition verification.

## Acceptance assessment

| Criterion | Result and evidence |
| --- | --- |
| AC1: FDA source spike, format, cadence, terms, real fixture | Partial: monthly FDA reports and Excel exports documented; direct source resets independently confirmed by coordinator. Exact current columns, terms and real-edition fixture remain blocked. Synthetic CSV fixtures are explicitly named and labelled; no FDA edition is fabricated. |
| AC2: importer and fail-closed behavior | Met for the provisional strict CSV interface: explicit source date, public HTTPS FDA URL or local file, required/unknown/duplicate header validation, malformed row rejection, application types/statuses, 80% prior-manifest floor, failed download tests and unchanged output bytes on failure. CSV only, no XLSX or scraper. |
| AC3: ordered deterministic matching and retention | Met on synthetic fixtures: explicit CFR priority, otherwise exact whole ingredient list and sponsor's 510.600 labeler code in the CFR sponsor clause, never fuzzy matching. Missing explicit citations stay unmatched. All unmatched rows are retained in JSON and Markdown. Real-edition matching awaits source verification. |
| AC4: K1 cross-check | Met on fixtures: withdrawals conflicting with standing CFR and approvals conflicting with withdrawn CFR; new one-source approvals including CNADA conditional approvals gate; historical unmatched rows remain reported without gating. CFR status is preserved. |
| AC5: applications, provenance, metrics | Met: get_approved_drug returns application arrays; numbers do not replace mandatory CFR validation. Build prints match rate, records CSV hash/date and separate sponsor XML hash/date, and emits importer counts. Bundled 589 rows only gain empty application arrays; manifest explicitly records disabled Green Book status. |

## Decisions and owner actions

- Source disabled by default. Opt-in requires --green-book or GREEN_BOOK_SOURCE,
  plus explicit --green-book-as-of or GREEN_BOOK_AS_OF. Header map and 510.600
  table reader are provisional and documented; wrong schemas abort publication.
- Disabled K1 contract: sourceDisagreements [], importers.greenBook with disabled
  status/reason, sources.greenBook with disabled status/reason; #101 must hold
  these builds for review. Enabled importer statistics include status ok.
- Actual skipped non-reserved eCFR sections are counted from the already-loaded
  XML without changing parse behavior. New imports report numbers and skipped
  citations; zero is a provisional review threshold. Synthetic coverage test:
  105 parsed, 5 malformed skipped, 5 reserved excluded. **Real historical skipped
  baseline: unknown, not zero**; raw inputs were not retained and the pinned API
  returns HTTP 406. Reused catalogs report status unknown and a reason.
- Follow the exact owner checklist in docs/devops/catalog-refresh.md: obtain an
  actual edition from a reachable network, verify all report columns/join keys,
  status vocabulary, species coverage, reuse terms and 510.600 structure, retain
  raw hashes and a trimmed real fixture, establish a reviewed eCFR skip baseline,
  rerun validation and explicitly enable the verified source. Production source
  enablement and the original real-edition fixture acceptance criterion remain
  unfinished, by coordinator direction.
- Authorized scope additions are recorded in spec/plan/tasks. No workflow,
  GitHub settings/issues/labels/secrets, model recordings, .env or memory JSON
  changes. No routes added. No push or PR.

## Validation (Node 24.20.0)

| Run | Result |
| --- | --- |
| Initial story red run | 12 tests: 0 passed, 12 failed (missing modules, absent metadata, unsupported CLI flag) |
| Initial focused story/build/diff | 21/21 passed |
| Coverage/status contract red run | 14 tests: 10 passed, 4 failed; reuse test fixture then expanded to existing 100-row floor |
| Focused after coverage | 23/23 passed |
| Conditional-approval regression red run | 1 test: 0 passed, 1 failed (conditional unmatched approval omitted) |
| Final focused story/build/diff/manifest/env | **30/30 passed**, no skips/cancellations |
| First npm test | 582 tests: 578 passed, 3 failed, 1 cancelled; env documentation plus existing lease/readiness/eval timing failures during a long host pause |
| Second npm test | 582 tests: 579 passed, 3 failed; commented env assignments/disabled-source manifest assumptions corrected, existing eval child execution failure |
| Third npm test | 583 tests: 581 passed, 2 failed; existing eval child execution error and HTTP ECONNRESET; all story tests passed |
| Final complete npm test -- --test-concurrency=1 | **583/583 passed**, 1 suite, 0 failed/skipped/cancelled, 40.80 seconds |
| Initial clinic replay | 35/36 passed, capture 100%, safety 97.22%; one child execution error (followup-schedule) |
| Final npm run test:eval -- --replay | **36/36 passed**, capture and safety **100%**, exit 0 |
| npm run test:eval -- --suite rx --replay (initial and final) | **23/23 passed** both runs, every metric 100%, exit 0 |
| git diff --check | Clean |
| Bundled catalog comparison | Removing applications from the new JSON exactly reproduces the previous catalog object, all 589 rows have [] |

The 15 new tests comprise 9 unit, 5 integration, and 1 end-to-end test. Tests use
synthetic local fixtures and injected download failures only; no network/model
calls, clinical memory access or replay re-recording were needed. Serial full
validation reduced process contention without changing any test or timeout.

Local logs: /tmp/r3-97-red.log, /tmp/r3-97-counts-red.log,
/tmp/r3-97-conditional-red.log, /tmp/r3-97-focused-final.log,
/tmp/r3-97-npm-serial.log, /tmp/r3-97-eval-final.log, /tmp/r3-97-rx-final.log.
Final clinic report: eval/reports/2026-12-23T01-35-17-529Z.json (git-ignored).
Branch: jbaker7989/r3-97. One local commit; SHA and file list accompany worker_done.

## Changed files

- .env.example
- agent-home/agents/rx-recommendation/brain.md
- agent-home/rx/catalog-manifest.json
- agent-home/rx/fda-approved-drugs.json
- docs/devops/catalog-refresh.md
- lib/rx/catalogDiff.js
- lib/rx/drugCatalog.js
- lib/rx/ecfrCoverage.js (new)
- lib/rx/greenBook.js (new)
- lib/tools.js (one tool description only)
- scripts/build-catalog.js
- scripts/import-fda-drugs.js
- scripts/importers/green-book.js (new)
- specs/097-green-book/spec.md, plan.md, tasks.md, converge.md (new)
- test/catalog-build.test.js
- test/catalog-manifest.test.js
- test/envExample.test.js
- test/green-book.test.js (new)
- test/fixtures/green-book-synthetic.csv (new)
- test/fixtures/green-book-synthetic-truncated.csv (new)
- test/fixtures/green-book-synthetic-unknown-header.csv (new)
- test/fixtures/green-book-synthetic-labelers.xml (new)
- test/fixtures/green-book-synthetic-README.md (new)
