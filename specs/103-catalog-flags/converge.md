# Convergence: #103

Branch: `jbaker7989/r4-103`. Implemented round 4 section 4 only, using K2 fixture
diffs. Spec Kit clarify/checklist/analyze/converge complete: acceptance criteria
are mapped to unit, real SQLite, real HTTP/OIDC and Chrome tests in tasks.md.

## Result and decisions

- Startup validates RX_ACTIVE_PRESCRIPTION_DAYS as a positive safe integer (180
  default). `start()` begins processing after store readiness; readiness/protected
  requests await the same promise. Construction alone does not open storage.
- The coordinator confirmed the #99 K2 addition: `catalogVersion` and
  `previousCatalogVersion`. A missing/mismatched version logs once per app and
  leaves catalogFlagsVersion untouched. Correcting the diff works on next startup.
  Matching malformed diffs fail closed. Checked versions skip detection inputs.
- CFR matching normalises `21 CFR`/section-sign prefixes; an existing reference
  takes priority even when its drug name would otherwise match. Exact names and
  tradeName/tradeNames match case-insensitively and are marked possible. No fuzzy
  matching. Ambiguous exact names retain every affected CFR as a possible flag.
- Withdrawn takes priority over removed, then label-changed for the same CFR.
  Only species/prescriptionOnly/text changes count. Open visits qualify regardless
  of age; closed visits require a valid, non-future date within the inclusive
  configured window. Deceased patients and missing patients never qualify.
- Flags, one catalog.flagged event per row and version metadata commit in one
  SQLite transaction. Flags and acknowledgements have append-only SQL triggers.
  An acknowledgement and its catalog.flag_acknowledged event commit together;
  the same actor's second acknowledgement returns 409. Audit failure rollback is
  verified for both operations. No clinical record or projection writer is called.
- Mine resolves the trusted actor through roster.staffId and compares recorded
  prescribedBy with the roster name using case/whitespace normalisation. Unlinked
  staff see an empty mine list. Whole clinic view and acknowledgements use
  canConsultRx (including its existing local-development trust convention).
  Machine clients are refused. GET is paged and durably audits returned scope.
- UI defaults the panel to mine, offers a whole-clinic toggle, shows possible
  confidence, and retains prescription badges after acknowledgement. Visit links
  target the prescription's visit; badge links target the corresponding inline
  catalog diff entry. Current-version entries include exact changed fields and
  safely escape diff text. Historical flags retain version/CFR/change; old full
  diff field details are not archived by this feature. Removed badges say
  "Removed from catalog"; withdrawn and label-change badges use the requested text.

## Test evidence

Failing first: unit/SQLite/HTTP 0/6, absent module/methods and 404 routes; Chrome
0/1, absent panel completion marker. Additional hardening first ran 9/11: missing
version-read method and malformed diff incorrectly accepted. Final focused tests:
11/11; combined focused/regression selection: 39/39. New coverage totals 12 tests
across unit, integration and end-to-end levels, plus the updated inventory assertion.

The SQLite byte-for-byte test captures raw records.data for all clinical records
and visits.json as a Buffer, processes flags/reprocesses/restarts, and compares
unchanged bytes. SQL triggers verify append-only flags/acks. Audit SQL failures
verify that flags, acks and version writes roll back together.

Initial broad run: 642/646 passed. Fixed the dotenv-first import invariant and
updated the disclosure inventory expectation. Two construction-only prescriber
tests exposed startup I/O racing store close (ENOTEMPTY); moving background startup
to start() removed that race. The targeted regression selection passed 39/39 and
the subsequent full run passed 651/651. No test timed out, so no origin/main
comparison was necessary. First full Chrome run passed 24/24.

Final required checks, on the final implementation:

| Command | Result |
| --- | --- |
| `npm test` | 651/651 passed, 1 suite, 0 failures/skips/cancellations; 49.00 s |
| `npm run test:eval -- --replay` | 36/36 cases, capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | 23/23 cases, all metrics 100% |
| `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | 24/24 passed, 0 failures/skips/cancellations; 14.39 s |
| `node --test test/catalog-flags.test.js` | 11/11 passed, 0 failures/skips/cancellations |
| `git diff --check` | clean |

## Files and remaining work

Implementation: `.env.example`, `lib/catalogFlags.js`, `lib/httpAudit.js`,
`lib/storage/authorityPort.js`, `lib/storage/sqliteAuthority.js`, `lib/store.js`,
`server.js`, `public/app.js`, `public/styles.css`.
Tests: `test/catalog-flags.test.js`, `test/browser/catalog-flags.browser.test.js`,
`test/http-audit-unit.test.js`.
Spec Kit: `specs/103-catalog-flags/{spec,plan,tasks,converge}.md`.

No unfinished #103 work or repository-owner action. Integration must retain #99's
coordinator-approved version fields; fixture diffs verify this contract without
editing #99-owned code. No dependency/prompt/replay changes, live imports, memory
JSON edits, repository settings, issue changes, push or PR. One local commit ends
with the requested co-author trailer.
