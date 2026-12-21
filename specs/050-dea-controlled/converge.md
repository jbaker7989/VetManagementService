# Convergence: #50

Branch: `jbaker7989/r2-50`. Runtime: Node 24.20.0, ESM, real node:sqlite.

## Acceptance and analysis

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: source parsing and every-drug field | Raw 1308.11–15 snapshot; II–V parser; per-schedule unit/catalog tests; whole ingredient and incidental-prose negatives; reviewed alias overrides | Met |
| AC2: known-controlled floor | All 12 required ingredient names checked against expected schedules before staging; removed butorphanol source test refuses publication and preserves prior bytes | Met |
| AC3: visible but blocked options | Trusted attachDoses metadata; real HTTP consultation retains controlled option; Chrome badge/disabled button/accessibility/explanation/no-form test | Met |
| AC4: store refusal | Real SQLite preflight and transactional save use the identical K2 message; forged null schedule cannot override catalog; HTTP proposal returns 400 with no pending action or saved medication | Met |
| AC5: legacy history | Existing scheduled entry loads unchanged and unrelated status edit succeeds | Met |

The actual save gate is inside applyVisit before medication completion and
transaction publication. Direct writes and approval callbacks therefore cannot
bypass the preflight gate. The current store appends incoming medication entries;
legacy entries are not resubmitted for unrelated edits. No MA-09 fields or bypass
were introduced. Dose/quote validation is unchanged, so options remain eligible
for clinical review while only prescribing is blocked.

Coordinator approval `msg_648c13867224` explicitly authorized attachDoses in
`lib/rx/uiContracts.js` and applyVisit/imports/shared gate helper in `lib/store.js`.
No new route was introduced, so ROUTE_INVENTORY needs no entry.

## Failing-first evidence

- `node --test test/rx-dea.test.js`: **11 tests, 1 passed, 10 failed** before
  implementation. The parser module did not exist; catalog metadata was missing;
  the build published despite a missing controlled ingredient; preflight returned
  null for butorphanol; HTTP projection retained the forged null schedule. The
  legacy-history regression already passed and was preserved.
- `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  node --test --test-name-pattern='controlled option'
  test/browser/ask-rx.browser.test.js`: **1 test, 0 passed, 1 failed**. The existing
  card had neither a controlled badge nor a disabled prescription button.
- First focused parser/build/SQLite/projection run: **17/17 passed**.
- HTTP test initially used a truncated drug name; the normal identity check
  correctly rejected it before the DEA gate. Corrected the fixture to the exact
  catalog name, then confirmed controlled consultation success and proposal block.
- First full `npm test`: **528 tests, 527 passed, 1 failed**. The existing manifest
  migration assertion expected only the FDA date. Updated it to include the new
  real DEA source while preserving all checks for original FDA provenance.

## Final validation

| Command | Result |
| --- | --- |
| `node --test test/rx-dea.test.js test/catalog-build.test.js test/catalog-manifest.test.js` | **22/22 passed**, 0 failed/skipped/cancelled, 1.92 s |
| `npm test` | **528/528 passed**, 1 suite, 0 failed/skipped/cancelled, 38.41 s |
| `npm run test:eval -- --replay` | **36/36 cases passed**, capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | **23/23 cases passed**, citation fidelity 23/23; all five metric gates passed |
| `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | **18/18 passed**, 0 failed/skipped/cancelled, 17.51 s |
| `git diff --check` | Clean |

General replay report: `eval/reports/2026-12-21T03-52-59-582Z.json`.
Rx replay report: `eval/reports/rx-9f042f9e-ad0b-4718-be58-6a370c37fd07.json`.
These reports are generated and ignored. The story adds 12 tests in rx-dea.test.js
and one browser test, covering unit, real datastore integration and HTTP/browser
end-to-end levels.

## Catalog provenance and boundaries

Downloaded part 1308 successfully once using compression (earlier requests
returned HTTP 406 requiring Accept-Encoding). Source:
https://www.ecfr.gov/api/versioner/v1/full/2026-12-17/title-21.xml?part=1308
The fixture preserves raw schedule sections 1308.11–15 and omits unrelated
exemption/administrative sections. Snapshot hash and exact override-file hash
are recorded in the DEA manifest entry. Local source replay has fetchedAt null;
online refreshes record their fetch time. The parser finds 272 numbered names.

`node scripts/build-catalog.js --dea-only` annotated all **589** existing sections,
of which **26** are scheduled. A deep comparison with HEAD after stripping only
deaSchedule proved the entire original catalog identical, including all drug
texts, metadata and asOf. No FDA parts 520–529 were fetched. Generated catalog
diff files were removed because they are outside the requested deliverables.

Clarify/checklist/analyze: whole-word boundaries prevent nalbuphine/buprenorphine
and methylphenobarbital/phenobarbital collisions; numbered entries avoid the
explicit exclusions in the opiate introduction. Matching uses section names
(active ingredient titles), never label warnings. Overrides cover tramadol's
chemical alias and the combined tiletamine/zolazepam entry. Multiple matches
choose the most restrictive schedule. Formulation/concentration exemptions are
conservatively blocked; state-specific scheduling remains out of scope. Future
archived imports must update/review the snapshot and overrides, as documented.

## Files and delivery

Changed: agent-home/rx/catalog-manifest.json, agent-home/rx/fda-approved-drugs.json,
agent-home/rx/dea-overrides.json, docs/devops/multi-agent-rx.md, lib/rx/dea.js,
lib/rx/drugCatalog.js, lib/rx/uiContracts.js, lib/store.js, public/rx.js,
public/styles.css, scripts/build-catalog.js, test/rx-dea.test.js,
test/browser/ask-rx.browser.test.js, test/catalog-build.test.js,
test/catalog-manifest.test.js, test/fixtures/dea-part1308.xml, and the four
specs/050-dea-controlled artifacts.

No .env contents were printed/copied, no agent-home/memory JSON was touched, and
no push, PR or issue changes were made. No unfinished story work or owner action
is required for this local deliverable; merge/integration belongs to coordinator.
