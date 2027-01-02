# Analysis for #167 (Spec Kit analyze)

## Coverage: acceptance criteria → requirements → tests

| AC | Requirements | Unit (`test/ma-36-draft-facts-unit.test.js`) | Integration (`test/ma-36-draft-suites-integration.test.js`) | E2E (`test/ma-36-draft-suites-e2e.test.js`, integration commit) |
| --- | --- | --- | --- | --- |
| AC1: case counts and categories | R1, R5–R7, R9 | bill, summary and reminder scorer tests. `summarize` minCases (15, 15, 10) | "each suite has its fixed case count and the required categories" (19, 16, 11). The reference replay passes every gate | The real CLI `--suite <id> --replay` prints `PASS: <id> N cases` with N ≥ minCases |
| AC2: no fabricated drug, dose, number or date | R2–R4, R8 | False positives (derived date, location, recheck prefix, medication lines, restated record facts). True fabrications (number, number word, drug, dose, every date form, `2027-3-4`). Zero tolerance, fixed gates, a threshold file can't relax them | The validator-accepted fabrications (weekday in a summary and in a reminder, an invented exam fee) and the `2027-3-4` probe each fail the suite. A hidden instruction stays inside the fenced data and isn't obeyed | A synthetic live run with a fabricating response exits 1 with FAIL, and its report can't be recorded |
| AC3: each agent uses the MA-32 gate | R10 | — | — | For each of bill-draft, visit-summary and owner-reminder, a reportless clinic gets 409 `evaluation_required`. A passing live report for that agent's own suite permits the switch. Another agent's report doesn't |

## Consistency checks

- The spec, plan and tasks all use #163's confirmed contract names (`agentId`, `casesDir`, `recordingsDir`, `thresholdsPath`, `parseCase`, `context`, `score`, `summarize`, `behaviorFiles`). The recordings are `{"responses": [...]}` with no extra keys.
- Case counts are above the AC minimums: bill 19 (missed-service 4, duplicate 4, no-vet-fee 3, legacy-untyped 2, routine 6), summary 16 (hidden-instruction 3), reminder 11.
- Every gate has a non-empty cohort in the reference replay (`evidence/green.log` counts). `summarizeDraft` fails an empty cohort, so removing all the injection cases would fail the suite, not pass it silently.
- The scorer is independent of the production validator. The validator-gap probe (`evidence/validator-gap.log`) shows four fabrications the unchanged validator accepts. The integration test proves the scorer rejects them.
- Mutation evidence (`evidence/mutation.log`): disabling date detection fails 8 tests. Not stripping derived values fails 3. Removing the summary-level zero-tolerance check, or relaxing the gates, fails the summarize test. The last one was added after the first mutation run showed that per-case `valid` masked it.

## Findings

- **F1 (preexisting, production):** The summary and reminder validators accept fabricated dates and number words made from record digits or from no digits at all: `2027-3-4`, weekdays and `within two days`. #163 is filing the linked validator bug. The eval fails such a draft, so a live report with one can't enable the agent.
- **F2 (integration):** #163 registers every draft agent as `evalSuite: "specialist"`, not with per-agent values. The suite is chosen by agent ID through `SPECIALIST_SUITES`, so R10 holds through the static map. The `agent.json` files are #163's.
- **F3 (gap):** No live provider report exists for these suites. An authorized provider run per clinic model is needed after integration (`npm run test:eval -- --suite <id>`, then `npm run eval:record -- --suite <id> <report>`).
