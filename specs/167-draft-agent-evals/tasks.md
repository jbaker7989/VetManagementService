# Tasks for #167

| Task | Description | AC | Level |
| --- | --- | --- | --- |
| T1 ✅ | Spec, clarify, plan, tasks, checklist | all | — |
| T2 ✅ | Red unit tests `test/ma-36-draft-facts-unit.test.js`: false positives (derived long date, location, recheck prefix, medication lines, restated record numbers, drugs and doses, fee-derived amounts) and true fabrications (invented number, number word, drug, dose, month-name date, weekday, relative date, unpadded `2027-3-4`). Scorer metrics for each suite. `summarize` zero tolerance, gates, minCases and malformed thresholds | AC2, AC1 | unit |
| T3 ✅ | Red integration test `test/ma-36-draft-suites-integration.test.js`: loads each suite through its contract and checks case counts and categories (AC1). Runs every case through the real prepare → buildDraftRequest → extractJson → validate pipeline with reference recordings. Each suite passes, with 0 fabricated facts. The adversarial recordings (unpadded date, word date, number word) pass the production validator, the scorer flags them, and the suite fails | AC1, AC2 | integration |
| T4 ✅ | Commit the red tests. Run them against unchanged production code and save `evidence/red.log` | — | — |
| T5 ✅ | Implement `draftFacts.js` and the three suite modules | AC1, AC2 | — |
| T6 ✅ | Cases, recordings, thresholds and the fee schedule (16 bill, 16 summary, 11 reminder) | AC1 | — |
| T7 ✅ | Green, refactor, regression: `npm test` subset, `test:eval --replay`, `--suite rx --replay`. Save `evidence/green.log` and `evidence/gates.log` | all | — |
| T8 ✅ (pending #163 counts commit) | Integration commit on #163: registrations, `evalSuite` values, `test/ma-36-draft-suites-e2e.test.js` (real CLI replay passes, synthetic fabrication fails, and the gate refuses an agent without its own live report) | AC3 | e2e |
| T9 ✅ | Analysis and converge | all | — |
| T10 ✅ | Codex review: complete-date matching and one-unit doses (red `8b2d190`, fix `0a81bd9`) | AC2 | unit |
| T11 ✅ | #163 contract update: `counts.fabricatedFacts` and `scorerFiles` (red `a4198e5`, fix `3d3b472`) | AC2, AC3 | unit, integration |
