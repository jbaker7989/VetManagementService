# Convergence: #71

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
