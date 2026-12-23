# Convergence #99

Constitution and round 4 plan read before implementation. Spec, plan, clarify,
acceptance checklist and contract analysis were recorded before implementation.
Issue #99 was read with gh; no GitHub data was changed.

## Implementation and decisions

- K1: createDrugCatalog defaults notices to []; tools return them; brain requires
  relevant cautions, exact notice excerpts for label-source cautions. K1 validator
  extension belongs to #83 and was not edited here.
- K2: importer counts/status/threshold, notices diff fields and escaped Markdown
  sections added; standalone catalog diff also reports attached notices. Coordinator
  requested catalogVersion and previousCatalogVersion on every build, including
  disabled imports; implemented and tested.
- K3: application numbers only. Preserve prior notices/withdrawals, deduplicate IDs,
  retain unmatched/partial records and CFR references across incremental builds.
  New unmatched withdrawals create sourceDisagreements. Real mixed rules isolate
  withdrawal sections so approval/sponsor-change numbers cannot withdraw drugs.
- Actual Federal Register responses omit pagination fields on zero hits and omit
  next_page_url on the final page; support both without accepting truncated pages.
  HTTP/schema/JSON/XML failures stop builds before staging/publication. URL host
  restrictions and redirect refusal apply to every page/XML download.
- Corrections, partial withdrawals and title-only withdrawal rules are retained
  unmatched/unparseable (threshold zero) for the existing review gates. Proposals
  are safety communications, never completed withdrawals. This avoids inferring
  whole-application actions from ambiguous documents.
- Live full builds import three Federal Register searches; offline/DEA-only builds
  retain prior state and explicitly report the safety importer disabled. Fixtures
  are trimmed real government responses with document numbers preserved. Safety
  and recall normalized unit cases are explicitly synthetic, not invented FDA
  records. No dependency, route, environment variable or UI changes.
- Shipped catalog only adds 589 empty notices arrays; manifest explicitly says
  live safety data has not been imported. No live catalog regeneration.

## Test evidence

| Run | Pass / total | Result |
| --- | --- | --- |
| Initial story test before implementation | 0 / 1 | Expected missing module |
| First implemented story suite | 7 / 7 | Pass |
| First full npm test | 644 / 647 | Three stale fixture/assertion failures, corrected |
| Catalog/build/manifest focused | 17 / 17 | Pass |
| Omitted-final-page regression, before fix | 7 / 8 | Expected malformed-response failure |
| Standalone notice diff regression, before fix | 8 / 9 | Expected missing notices field |
| Focused catalogs plus safety | 22 / 22 | Pass |
| Truncated-XML regression, before fix | 10 / 11 | Expected missing exception |
| Final focused catalogs plus safety | 24 / 24 | Pass |
| Final npm test | 651 / 651 | Pass; 1 suite; 0 failures/skips/cancellations; 50.21 s |
| npm run test:eval -- --replay | 36 / 36 | Pass; capture/safety 100% |
| npm run test:eval -- --suite rx --replay | 23 / 23 | Pass; all metrics 100% |

No timing failures occurred, so no main-branch timeout comparison was needed.
No UI work; browser suite not required. No replay recordings were changed.
`git diff --check` is clean. Tests make no external requests; the live spike was
run separately and wrote only temporary importer output, never catalog data.

Live spike: original withdrawal query 194 hits (55 Notice-only); three-year
window 14 hits; production importer retained 13 withdrawals with 3 ambiguous
records requiring review, and hashed 23 inputs. Preliminary smoke runs exposed
the omitted empty/final page fields and plural heading format; final live smoke
completed successfully with these real formats supported.

## Owner and source limitations

The CVM safety/product/recall pages returned HTML 200, but no structured export
was verified; no scraping was performed. The attempted withdrawn-approvals page
returned 404, and openFDA has no verified animal recall endpoint. The runbook
documents exact URLs, queries, formats and fixture provenance. Coverage does not
include CVM web-only safety/recall notices. A verified structured government
source and real safety/recall fixtures remain future integration work.

Owner review is required before a live catalog refresh is published, especially
while Green Book application matching remains disabled and these withdrawals
are unmatched. This worker made no repository settings, labels, secrets, issue,
memory-file, push or PR changes. One local co-authored commit on
`jbaker7989/r4-99`; only section-owned implementation files and tests/new files.

## Review fixes: removed identities and partial withdrawals

K2 addition for #103: `scripts/build-catalog.js` publishes top-level
`removedDrugs: [{ cfr, name }]` using the previous catalog, in the same order
as the unchanged `removed` CFR list. Builds with no removals publish `[]`.

K3 refinement: matching one application in a shared CFR section no longer
withdraws the section. `withdrawnApplications` is deduplicated, sorted, and
carried forward from the previous catalog alongside notices and withdrawal
state. Only a nonempty application list with every application withdrawn
sets `status: "withdrawn"` and `withdrawal`. A new matched partial withdrawal
attaches its notice and emits `notices.partialWithdrawals` with the matched
application numbers and remaining applications; it creates no source
disagreement. Unmatched applications still follow the existing review gate.
Repeated notices add no notices, partial-withdrawal rows, or newly-withdrawn
entries. These changes refine the earlier partial-match discussion above:
partially matched documents with missing applications still require review;
a fully matched sponsor withdrawal within a shared section does not.

Four new regressions span unit, integration and end-to-end fixture builds.
Before implementation, the focused suite passed 11/15 and failed 4/15 for
the expected defects: missing removed identities, premature shared-section
withdrawal, exclusion from search, and premature fixture-build withdrawal.
After implementation it passed 15/15. Tests cover cumulative A-then-B
withdrawals across fresh inputs, search visibility, exact recommendation
rejection `drug is withdrawn`, idempotency, previous product names, empty
removals, and the existing single-application case. No network or replay
recording changes were needed.

| Review validation | Pass / total | Result |
| --- | --- | --- |
| New regressions before implementation | 11 / 15 | Four expected failures |
| Focused safety-notice suite after fixes | 15 / 15 | Pass |
| First full npm test after fixes | 654 / 655 | One stale expected catalog shape |
| Final npm test | 655 / 655 | Pass; 0 failures/skips/cancellations; 37.69 s |
| npm run test:eval -- --replay | 36 / 36 | Pass; capture/safety 100% |
| npm run test:eval -- --suite rx --replay | 23 / 23 | Pass; all metrics 100% |

Updated the existing catalog-build expected shape to include the new empty
`withdrawnApplications` array. `git diff --check` is clean. Review edits are
limited to safetyNotices.js, build-catalog.js, the two tests, and these story
tasks/convergence records. No push or PR was performed.
