# Tasks: #94

- [x] T1 Spec, clarification record and plan (`spec.md`, `clarify.md`, `plan.md`).
- [x] T2 Baseline: Rx and clinical replays, and the Rx behaviour digest, on r14/plan (`evidence/green.log`, "before").
- [x] T3 Red: write the tests below and run them against the unchanged `lib/rx/dose.js` (`evidence/red.log`: 10 fail, 22 pass).
- [x] T4 Implement the explicit conversion in `lib/rx/dose.js` (`plan.md`, Display rules).
- [x] T5 Green: targeted tests, the browser Ask Rx suite, full `npm test` with and without PostgreSQL, both replays and the digest (`evidence/green.log`).
- [x] T6 `git diff --check`; converge (`converge.md`).

## AC-to-test matrix
All new tests are in `test/rx-dose-formula.test.js`.

| AC | Level | Test |
| --- | --- | --- |
| AC1, AC1a | unit | `#94 AC1 unit: 30 kg carprofen shows the explicit conversion and multiplies out` |
| AC1, C2 | unit | `#94 AC1 unit: pounds gain decimals only when the rate needs them` |
| AC1b | unit | `#94 AC1b unit: per-kg doses show the recorded weight unrounded` |
| AC1c | unit | `#94 AC1c unit: ranges show both ends consistently for per-lb and per-kg rates` |
| AC1, C8 | unit | `#94 AC1 unit: loading and maintenance phases each carry their own checkable formula` |
| AC2, AC2a, AC2b | unit (property) | `#94 AC2 property: every label fixture, at every weight, re-evaluates from its displayed numbers`. It covers all 28 per-weight label fixtures at 25 fixed weights (1e-7 kg, 0.001 kg, 30 kg, 29.99, 30.01 and others), 120 seeded weights, and the largest accepted whole kg per fixture; ten times that weight is refused. |
| AC2, AC2b | unit (property) | `#94 AC2 property: random per-lb and per-kg rates and ranges re-evaluate at seeded weights` (1500 cases) |
| AC1 | integration | `#94 AC1 integration: the Ask Rx pipeline (validation, safety alerts, dose attachment) carries the explicit formula unchanged`. It uses the real `createRxAgent` with the replayed `eval/rx/recordings/dog-osteoarthritis.json`, a SQLite store, `validateRecommendation`, the code-checked `concurrent-nsaid` safety alert and `attachDoses`. |
| AC1 | end-to-end | `#94 AC1 end-to-end: a signed-in veterinarian's Ask Rx consultation over HTTP returns a formula whose numbers multiply out`. The flow is OIDC sign-in, then `POST /api/visits/:id/rx-consultations` with the replayed recommendation, the formula re-evaluated from the JSON, and the card text rendered by the shipped `public/rx.js` `renderRecommendation` (via `test/helpers/rx-card-text.js`). |
| regression | unit | `test/rx-dose.test.js` `unit: exact conversion, displayed formula, …`: the expected formula is updated to the explicit conversion. |
