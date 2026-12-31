# Tasks: #56 MA-14

- [x] T1 Read constitution, round 17 plan, issue #56; inspect modules (plan.md).
- [x] T2 Spec, clarify, checklist, plan, analyze (spec.md, plan.md).
- [x] T3 Unit tests first: `test/agent-handoff-unit.test.js` (AC1 pair allow/deny, unknown/self; AC2 depth 0/1/2/3, cycle; AC4 permission intersection, frozen/forged envelope, initiator copy; AC5 hop timeout and budget decisions; AC3 legacy-compatible hash and validation).
- [x] T4 Integration tests first: `test/agent-handoff-integration.test.js` on real SQLite store (AC1 refusal audit with no message row; AC2 two-hop chain persisted, cycle and depth-3 refused; AC3 parent/depth columns round-trip, chain verifies with legacy + new rows, archive projection/verification of both shapes; AC4 initiator/run id on every row, vet-only callee refused for service initiator; AC5 controlled timeout writes error row, budget boundary refuses next hop).
- [x] T5 E2E test first: `test/agent-handoff-e2e.test.js` (HTTP staff sign-in + job worker + SQLite + fixture registry: visit close drives a two-hop draft queued for staff; cycle, depth-3 and unlisted attempts refused and audited; slow callee times out; admin conversation API shows tree; non-admin denied) and viewer render assertion.
- [x] T6 Record red run (evidence/red.log): tests fail for the missing behavior.
- [x] T7 Implement agentMessages validation/hash, storage columns + migrations + archive, handoff engine, jobs/rx/specialist wiring, audit vocabulary, viewer.
- [x] T8 Focused green run (evidence/focused.log); affected existing suites; full `npm test` (evidence/npm-test.log).
- [x] T9 Converge (converge.md) and commit.

## Test → AC map

| Test | Level | AC |
| --- | --- | --- |
| unit: pair authorization | Unit | AC1 |
| unit: depth boundary and cycle | Unit | AC2 |
| unit: hash/validation of hop fields | Unit | AC3 |
| unit: permission intersection and envelope integrity | Unit | AC4 |
| unit: timeout and budget decisions | Unit | AC5 |
| integration: refusal audit, persisted tree, archive, timeout, budget | Integration | AC1–AC5 |
| e2e: worker two-hop draft, refusals, timeout, admin tree API | E2E | AC1–AC5 |
| browser: viewer indents the hop tree | E2E (UI) | AC3 |

## Evidence

- Red (before implementation): 13 node tests and 1 browser test, all failing for the missing behavior (`evidence/red.log`).
- Focused green: 17 tests, 16 passed, 0 failed, 1 skipped (PostgreSQL variant without `VET_PG_TEST_URL`) (`evidence/focused.log`).
- PostgreSQL 16.15: 110 tests, 110 passed across 12 PG-backed files, including the new PG hop-tree test (`evidence/postgres.log`).
- Full `npm test -- --test-concurrency=1`: 1736 tests, 1692 passed, 0 failed, 44 skipped (`evidence/npm-test.log`). The first full run (`evidence/npm-test-initial.log`) is explained in converge.md.
- Rx replay: 24/24 passed (`evidence/replay-rx.log`).
- Browser viewer: 4/4 passed on the committed code. Reruns at load average about 245 hit Chrome launch timeouts in every test, the existing ones included (`evidence/browser.log`).
