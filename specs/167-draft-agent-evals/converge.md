# Converge for #167

**Story branch:** `jbaker7989/next-priority-167` (`/Users/jbaker/orca/workspaces/vet-agent-build/next-priority-167`) from `afb9b0f`.
**Integration branch:** `jbaker7989/next-priority-167-integration` (`/Users/jbaker/orca/workspaces/vet-agent-build/next-priority-167-integration`). It is #163 `6b0a71d`, with the story merged in and the shared registration and e2e commit `614a443`.

| AC | Status | Evidence |
| --- | --- | --- |
| AC1: ≥15 bill (missed, duplicate, no vet fee, legacy untyped), ≥15 summary (hidden instruction), ≥10 reminder | Met: 19 bill (missed-service 4, duplicate 4, no-vet-fee 3, legacy-untyped 2, routine 6), 16 summary (hidden-instruction 3), 11 reminder | `evidence/green.log`, `evidence/integration-gates.log` (`PASS: bill-draft 19 cases`, `visit-summary 16`, `owner-reminder 11`) |
| AC2: no fabricated drug, dose, number or date in any summary or reminder | Met in the eval. `noFabrication` is a fixed 100% gate, `maxFabricatedFacts` must be 0, and `counts.fabricatedFacts` is carried per case. Validator-accepted fabrications (`2027-3-4`, weekdays, number words) fail the suite and can't become evidence | `evidence/validator-gap.log`, unit and integration tests, `evidence/integration-counts-probe.log` |
| AC3: each agent uses the MA-32 gate | Met on the integration branch, but the count assertion waits for #163's commit. Each agent is refused (409 `evaluation_required`) until its own passing live report is recorded. Another agent's report and a fabricating live report are both refused | `test/ma-36-draft-suites-e2e.test.js`. `evidence/integration-e2e-runner-unchanged.log` has 1/3 on the unchanged runner, failing only the two count assertions. `evidence/integration-counts-probe.log` has 36/36 with the counts pass-through |

## Three test levels

- **Unit:** `test/ma-36-draft-facts-unit.test.js`, 16 tests.
- **Integration:** `test/ma-36-draft-suites-integration.test.js`, 6 tests. Fixed fixtures run through the real prepare, redaction, `buildDraftRequest`, `extractJson` and `validate` pipeline.
- **E2E:** `test/ma-36-draft-suites-e2e.test.js` on the integration branch, 3 tests. It covers the real `scripts/eval.js` and `scripts/eval-record.js` CLIs, plus the admin switch over HTTP with OIDC.

## TDD record

| Step | Commits | Evidence |
| --- | --- | --- |
| Red | `4808503` | `evidence/red.log` (`ERR_MODULE_NOT_FOUND`) and `evidence/validator-gap.log` |
| Green | `3fbabc7` | `evidence/green.log` |
| Mutation | — | `evidence/mutation.log` |
| Codex review, red → green | `8b2d190` → `0a81bd9` | `review-red.log`, `review-green.log` |
| Contract update, red → green | `a4198e5` → `3d3b472` | `counts-red.log`, `counts-green.log` |

## Open items

1. #163 has to commit its runner `counts` pass-through. The e2e `fabricatedFacts > 0` assertions are red until then, by design.
2. The CI replay steps are in `integration/ci-replay-steps.patch`. It is based on #163's uncommitted triage step.
3. The production validator accepts fabricated dates and number words (F1). #163 is filing a linked bug.
4. There is no live provider evidence yet. Each clinic model needs an authorized run: `npm run test:eval -- --suite <id>`, then `npm run eval:record -- --suite <id> <report>`.
