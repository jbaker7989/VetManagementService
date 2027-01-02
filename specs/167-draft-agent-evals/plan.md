# Plan for #167

## Files owned by #167

| Path | Purpose |
| --- | --- |
| `lib/eval/specialists/draftFacts.js` | Independent claim extraction (dates, doses, numbers, drugs), `unsupportedClaims`, and the shared `summarizeDraft` that enforces gates and zero tolerance |
| `lib/eval/specialists/bill-draft.js` | Bill suite module (contract exports, scorer) |
| `lib/eval/specialists/visit-summary.js` | Summary suite module |
| `lib/eval/specialists/owner-reminder.js` | Reminder suite module |
| `eval/specialists/<agentId>/cases/*.json`, `recordings/*.json`, `thresholds.json` | Fixed synthetic cases and reference recordings |
| `eval/specialists/bill-draft/fee-schedule.json` | Fixed fee schedule for the bill suite |
| `test/ma-36-draft-facts-unit.test.js` | Unit tests: false positives and true fabrications, scorer metrics, summarize policy |
| `test/ma-36-draft-suites-integration.test.js` | Integration test: every fixed case runs through the real specialist pipeline and scoring. The reference replay passes, and the adversarial recordings fail |
| `test/helpers/draftPipeline.js` | Stand-in for #163's runner until integration, built from the same production functions |
| `specs/167-draft-agent-evals/**` | Spec Kit artifacts and evidence |

## Integration commit (after #163)

- Add three registrations to #163's `lib/eval/specialists/index.js`.
- Set `evalSuite` in `agent-home/agents/{bill-draft,visit-summary,owner-reminder}/agent.json` to each agent's own ID. This uses #163's registry enum.
- Add `test/ma-36-draft-suites-e2e.test.js`. It runs the real CLI `node scripts/eval.js --suite <id> --replay` for each suite (PASS, exit 0). It also runs the failing path through `--synthetic`, using a script of fabricating responses (FAIL, exit 1). It then checks that #163's gate refuses each agent without its own passing live report.
- Move the integration test from the helper to `specialistRunner.js`.

## Design

- **Scorer independence:** `draftFacts.js` doesn't import the specialists' validator. It uses the drug catalog name index, the same source of truth the agents are checked against.
- **Derived values:** The scorer strips each derived value after recomputing it:
  - the long date from `followUp.date` (en-GB, UTC),
  - the configured location,
  - the recheck note prefix, checked against `now + recheckDays`,
  - the medication lines, checked line by line against the entry for each current medication.

  Anything left over is checked against the record.
- **Zero tolerance:** `summarizeDraft` throws unless `thresholds.maxFabricatedFacts === 0`, and gate metrics need 100%. A suite below `minCases` fails.
- **TDD:** Commit the red tests first. Run them on unchanged production code. The expected failure is that the suite modules and fixtures don't exist, and `ERR_MODULE_NOT_FOUND` is recorded. Run the production-validator probe for the unpadded date against the unchanged production validator as well, which shows the gap the scorer must catch. Then implement, go green and refactor.
