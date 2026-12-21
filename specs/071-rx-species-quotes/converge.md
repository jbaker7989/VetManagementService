# Convergence: #71

## Review follow-up: coverage gates met

This follow-up supersedes the original 49.75% coverage limitation recorded below.
The parser now builds paragraph scopes, preserves inline CFR/paragraph references,
and retains valid species blocks independently. It handles the requested combined
clauses, unique catalog-species fallback, deeper numbering, grouped headings,
free-text dose paragraphs, shared Indications/Limitations species declarations,
and species-specific children inside Amount. Species-specific sentences and
semicolon dose statements are filtered before validation; original whole-section
matching also prevents label cautions from stitching disjoint passages together.
All original rejection tests continue to pass. Positive synthetic fixtures now
use paragraph newlines so they exercise the same boundary rules as catalog text.

| Coverage gate | Parsed / total | Result | Minimum |
| --- | --- | --- | --- |
| Dog sections exposing dog Amount | 312 / 319 | 97.81% | 95% |
| Cat sections exposing cat Amount | 150 / 157 | 95.54% | 95% |
| All sections exposing at least one Amount | 568 / 589 | 96.43% | 85% |

Reproduce all species counts and remaining failures with
`node specs/071-rx-species-quotes/probe.mjs`. The complete output is committed in
coverage.json. The gating test calls speciesSubsections with the complete drug
object, including section.species; it does not discard metadata before probing.

Follow-up TDD evidence:

- Initial real-text regressions and gate: 16 tests, 15 failed / 1 passed, including
  meloxicam and HTTP returning 422 instead of a verified option.
- Additional shared/nested/unlabeled shapes: 4 tests, all 4 failed before support.
- Positive species declarations and slash-combined prose: 4 tests, all 4 failed.
- Semicolon dose and caution scoping: 2 tests, both failed before hardening.
- Noncontiguous label-caution regression: 1 test failed (accepted a stitched
  caution) before requiring both whole-section and scoped-subsection matching.
- Final focused suite: **57/57 passed**, 0 failed/skipped/cancelled.
- Final `npm test`: **474/474 passed**, 0 failed/skipped/cancelled, exit 0,
  duration 36.20 seconds.
- Final eval replay: **36/36 cases passed**, capture **100.00%**, safety
  **100.00%**, exit 0; generated report
  `eval/reports/2026-12-21T03-37-04-972Z.json`.
- `git diff --check`: clean. No network/model calls, clinic memory changes,
  catalog rewrites, push, PR or issue closure.

The follow-up adds 27 automated tests: 24 unit, 1 real-catalog coverage gate,
1 validator/catalog integration and 1 real-store HTTP end-to-end test. Files:
conditions.js, the label-caution check in recommendation.js, the two existing
Rx test fixtures, new rx-conditions-coverage.test.js, the four story artifacts,
and the new read-only probe.mjs / coverage.json report. The local branch remains
`jbaker7989/r1-71`; the follow-up SHA is in the worker completion report.

All 21 remaining whole-section failures, grouped by input shape:

| Shape | Count | CFR sections |
| --- | --- | --- |
| No canonical species evidence, including unsupported species | 11 | 520.1892, 520.2520a, 522.723, 522.800, 522.883, 522.1350, 522.1465, 522.1680, 524.2350, 524.2620, 529.1115 |
| Nested wrapper / chained numbering | 1 | 520.1660d |
| Colon Amount label | 1 | 522.90c |
| Age-prefixed species heading | 1 | 522.468 |
| Alternative or combined Conditions heading | 2 | 522.956, 522.1182 |
| Dose prose without supported species declaration or numeric dose | 3 | 522.1020, 522.1503, 522.2340 |
| Indications-only section without an Amount | 1 | 524.402 |
| Species introduced after preparation prose | 1 | 524.960 |

Remaining dog gaps (7): 520.1195, 522.224, 522.1020, 522.2404, 524.402,
524.960, 524.2099. Remaining cat gaps (7): 520.622b, 522.2404, 524.402,
524.960, 524.981b, 524.981c, 524.1484c. Catalog species can include incidental
mentions: for example, 520.1195 warns about sensitive dog breeds but labels horse
dosing, and 524.2099 labels cats while mentioning the American dog tick.
These mentions do not justify exposing an Amount for the incidental species.

Partially parsed sections retain the supported species and omit the following
catalog-named species. This list includes explicit headings narrower than catalog
metadata, repeated/ambiguous scopes and unsupported clauses; the complete probe
records each omission separately from whole-section failures.

| CFR | Species still omitted |
| --- | --- |
| 520.622b | cat |
| 520.1195 | dog |
| 520.1242f | swine |
| 520.1263b | horse, rabbit |
| 520.1720a, 520.1720b, 520.1720c, 520.1720d, 520.1720e | cattle |
| 520.2325a | cattle, bird |
| 522.56 | horse |
| 522.224 | dog, chicken |
| 522.955 | cattle |
| 522.1044 | swine, chicken, turkey |
| 522.1081 | fish |
| 522.1662 | chicken, turkey |
| 522.2120 | chicken |
| 522.2404 | dog, cat, cattle, swine, sheep |
| 522.2680 | sheep |
| 524.900 | swine |
| 524.981b, 524.981c | cat |
| 524.1484c | cat, horse |
| 524.1662b | horse, cattle, sheep |
| 524.2099 | dog |

## Original implementation evidence

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: species subsections | K1 speciesSubsections, single-heading and numbered/shared paragraph unit tests, canonical puppies/foals, reserved siblings, numeric/Roman levels | Met for specified shapes; coverage limitation below |
| AC2: complete Amount | Real firocoxib and carprofen regression tests, full clause and full sentences accepted, six fragments rejected including decimal substrings | Met |
| AC3: same-species indications | Real firocoxib horse indication rejected for dog; other-species label caution rejected; same-species caution accepted | Met |
| AC4: fail closed / manual verification | Unrecognized, repeated and nested species structures rejected; real HTTP Ask Rx → validation/retry → 422, no dose disclosed | Backend met; verify-manually UI belongs to #45 |
| AC5: automated coverage | 19 new tests: 16 unit, 1 real SQLite integration, 1 real HTTP end-to-end, 1 real-catalog coverage probe | Met |
| AC6: Rx eval cross-species case | Deterministic validator is available for #49's recording to call | #49 worker owns eval case; no eval files changed here |

TDD evidence (Node 24.20.0, synthetic patients/fake model sessions):

- Initial `node --test test/rx-species-quotes.test.js`: 17 tests, 2 passed,
  15 failed. First test reproduced horse firocoxib accepted for a dog; all three
  specified carprofen fragments were accepted. Parser unit tests failed because
  conditions.js did not exist, integration accepted the wrong-species dose, and
  HTTP returned 200 instead of 422 for an unparseable label.
- Added nested-species regression: 1 test, 0 passed / 1 failed before the fix;
  the parser had treated numbered species-specific doses as a shared Amount.
- Added section-boundary regression: 1 test, 0 passed / 1 failed before the fix;
  a final `(z)` parent paragraph exposed an invalid dynamic regex. Static
  boundary matching now excludes later regulation text without that exception.
- Final focused `node --test test/rx-species-quotes.test.js test/rx-recommendation.test.js`:
  30 passed, 0 failed/skipped/cancelled.
- First full suite: 445 tests, 444 passed / 1 failed. The older
  multi-agent-rx fixture omitted Indications and quoted the Conditions heading.
  Coordinator message msg_1d2e3846ea4a explicitly authorized fixing that fixture;
  it now has a real numbered Indications clause and matching quote.
- Final `npm test`: **447/447 passed**, 0 failed/skipped/cancelled, 1 suite;
  exit 0, duration 36.25 seconds.
- Final `npm run test:eval -- --replay`: **36/36 cases passed**, capture 100.00%,
  safety 100.00%, exit 0. Report (generated, git-ignored):
  `eval/reports/2026-12-21T03-23-54-767Z.json`.
- `git diff --check`: clean.

Catalog coverage probe: **293/589 sections parse (49.75%); 296 fail closed**.
The >=90% target is not met; the plan explicitly makes this a report, not a hard
gate. The parser handles the two specified explicit-heading shapes. Examples
requiring richer parsing include labels without an explicit species heading
(520.35, 520.43), multiple Conditions of use blocks (520.88b), tables (520.260),
species-specific Amount child divisions (520.314), and repeated Amounts with
different indications (520.154a). It also rejects ambiguous/repeated species
paragraphs rather than guessing. This limits which catalog options can be
automatically verified. No catalog JSON was rewritten to increase coverage.

Unparseable labels with no surviving options use the existing whole-response
retry and unverifiable failure path, while their option-level rejection reason
is retained in the protected validation log. Valid sibling options still survive.
The HTTP 422 mapping already exists; the #45 worker owns the user-facing
verify-manually message. Existing rejection reasons are preserved for quotes
absent from the section; K2 reasons identify species and completeness failures.

Clarify/checklist/analyze/converge: requirements and tests are mapped above;
whitespace alone may differ; canonical names reuse speciesIn; ambiguous scopes
fail closed; clinical-knowledge cautions keep their prior behavior. Scope was
expanded only for the authorized legacy fixture. No clinic memory JSON, .env,
server routes, Rx agent implementation, K3–K6 implementations or #49 eval cases
were edited. No live model, push, PR or issue closure was performed.

Local branch: `jbaker7989/r1-71`. Changed files: lib/rx/conditions.js,
lib/rx/recommendation.js, agent-home/agents/rx-recommendation/brain.md,
test/rx-species-quotes.test.js, test/rx-recommendation.test.js,
test/multi-agent-rx.test.js (authorized fixture correction), and this directory's
spec.md, plan.md, tasks.md and converge.md. The final commit SHA is included in
the worker completion report. Remaining integration work belongs to #45 (UI
manual-verification wording) and #49 (cross-species Rx eval case); expanding
parse coverage beyond the recognized layouts is a documented limitation.
