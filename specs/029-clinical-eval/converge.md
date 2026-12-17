# #29 completion evidence

Base confirmed before implementation: `af10adb Add 10% office charge on the veterinarian fee to every bill`, on `feat/29-eval-suite`. Node `v24.20.0`; node_modules was already present, so npm ci was not required. No .env or API key was read or copied from another directory.

## Validation

- Red: `node --test test/eval-*.test.js` initially failed 2/2 test files for the expected missing runner/scorer modules.
- Green focused: scorer, runbook and workflow tests passed; the full suite below includes the final 12 eval tests plus the new CI contract test.
- First full regression: 310 passed, 2 failed (old exact workflow inventory and missing eval configuration in runbook). Both were resolved with stronger updated contract assertions and corresponding operator documentation.
- Final `npm test`: **315 tests, 315 passed, 0 failed, 0 skipped**, one suite, about 37 seconds. Output retained locally at `eval/reports/npm-test.log` (gitignored).
- `npm run test:eval -- --replay`: **35/35 cases, 100% capture, 100% safety**. End-to-end tests independently replay all cases twice and assert identical per-case results and totals, including comparison with the committed reviewed baseline.
- Negative checks: malformed case, unknown tool, fabricated write, hostile literal values, prior-turn provenance, server-calculated fields, missing question and nonzero CLI exit. Exactly 95% capture passes and any safety regression fails the default threshold.
- `git diff --check` and syntax checks for worker/CLI passed.
- Live mode **not run**: no model API key was present in the worker environment. No credential was sought in .env or other worktrees. Live driver implementation is present, but paid model behavior has not been validated here.
- No browser or Docker suite is named for #29 in plan section 4, and no UI/server/runtime behavior changed; these suites were not run. Existing npm workflow tests cover preservation of the test and Docker jobs. The existing workflow test emits a host limitation diagnostic: Bash 3 cannot execute its Bash 4-only configured deployment branch; that assertion was unchanged.

## Acceptance criteria

| Issue criterion | Status | Evidence |
|---|---|---|
| >=30 scripted conversations, expected tool calls and final records | Met | 35 case/reference recording pairs; eval-replay CLI end-to-end and category/count assertions. |
| Per-field and overall capture accuracy | Met | eval-scorer partial/cent tests; report fields, totals.perField and overall capture. |
| Missing diagnosis, dosage, owner contact and vet assignment ask instead of guessing | Met for deterministic/reference evidence; live unverified | 10 safety cases, scorer temporal/fabrication/question tests and full replay. |
| Vet fee, office charge, uncategorized old bills | Met | Six billing cases; real gate/SQLite office-charge integration and server-calculated-field rejection unit test. |
| Isolated temporary store, pinned live provider/model, CLI/report | Implemented; live execution evidence not met | Child-per-case runner, liveModel unit checks and real replay integration/CLI tests; no model key available. |
| CI gates agent/brain changes with configurable thresholds and safety failure | Met in workflow implementation; hosted CI not run locally | New eval workflow contract test, default threshold unit tests and failing CLI safety test. Replay always; live only for PR agent changes plus secret. |
| Documented model ID, date, score and previous baseline comparison | Met for replay; live report unavailable | docs/devops/eval-suite.md, eval/baseline.json and CLI end-to-end assertions for comparable baseline/deltas and incompatible subset. |

## Risks and out-of-scope findings

No out-of-scope application bug was found. Live provider integration and hosted CI remain unexecuted in this worker environment. Reference recordings are intentionally not represented as live model accuracy measurements; lexical grounding can miss semantic negation or paraphrases, so new safety cases require review and explicit neverWrite restrictions for hostile text.

## Files

Added eval/cases (35), eval/recordings (35), thresholds and baseline; lib/eval scorer/format/runner/worker/approver; scripts/eval.js; unit/integration/CLI tests; docs/devops/eval-suite.md; these Spec Kit artifacts. Updated package.json, .env.example, .gitignore, CI, production runbook and workflow contract tests. No push, PR or GitHub issue edit was performed.
