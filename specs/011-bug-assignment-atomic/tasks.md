# Tasks #24

- [x] Issue and measurable ACs linked to detailed cycle3 plan; spec/plan/clarify/checklist refined before code.
- [x] Prior-cycle (cycle2) reviewed tree confirmed as base (be1e3b3); shared contract `store.assignOpenVisit(input, context)` kept.
- [x] Three test levels FIRST (6 new tests in `test/bug24-assignment-atomic.test.js`, child `test/helpers/assignment-race-child.js`).
- [x] Expected RED captured: 6/6 fail on the unchanged implementation (`three-cycle-evidence/cycle3-bug24-red.log`).
- [x] `lib/assignmentDecision.js` pure rule; `store.assignOpenVisit` + `commitChangeIn` helper; `lib/assignment.js` queue removed.
- [x] GREEN: focused 6/6, full `npm test` 252/252, 0 skipped (`three-cycle-evidence/cycle3-bug24-green.log`).
- [ ] Codex focused/full/Docker/browser gates (coordinator).
- [ ] Eligible issue Done then independent Claude review/fix gate.
- [ ] Final report/commit push/upstream SHA verified (coordinator; this worker does not push).

## Test -> AC map (all in test/bug24-assignment-atomic.test.js)
| Level | Test name | ACs | RED reason on unchanged tree |
|---|---|---|---|
| Unit | `#24 unit: decideAssignment selects the latest non-closed visit, clears it, and rejects a clear or a reasonless check-in without one` | AC2 (rules) | module `lib/assignmentDecision.js` missing |
| Integration (2 real processes, real SQLite) | `#24 integration (two real processes, real SQLite): simultaneous check-ins that both start before any visit exists commit ONE open visit` | AC1, AC2 (per-principal events) | reproduces defect: open visits `["v-0001","v-0002"]` |
| Integration (2 real processes, real SQLite) | `#24 integration (real processes, real SQLite): a close racing an assignment is linearized and the response is the committed visit` | AC1, AC2 (close race) | assignment committed onto the already-closed `v-0001` |
| Integration (real SQLite store) | `#24 integration (real SQLite): same request ID retry replays without a second event; a changed operation or principal is 409` | AC2 (retry/conflict, concurrent legit updates, 404/400 in tx) | `assignOpenVisit` not a function |
| Integration (real SQLite trigger) | `#24 integration (real SQLite trigger): an audit outage rolls the whole assignment back and the keyed retry commits exactly once` | AC2 (audit atomicity, retry) | keyed retry of a committed check-in became a different operation -> 409 |
| E2E (2 spawned `node server.js`, one volume, real HTTP, restart) | `#24 e2e (two spawned node server.js on one volume): concurrent HTTP check-ins leave one open visit per patient, consistent responses and durable events after restart` | AC3, AC2 (404/400/clear over HTTP, trusted actor/clinic/request IDs) | servers answered different visits (`v-0001` vs `v-0002`) for one patient |

Regression supplement: `test/assign-veterinarian.test.js` (18 existing route tests) unchanged and green.
`test/http-disclosure.test.js` test double gained one additive `assignOpenVisit` context spy (the route now commits
through it); the asserted property (transaction receives the HTTP request ID, no duplicate HTTP success event) is unchanged.
