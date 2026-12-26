# Converge: #233 Deterministic agent-workflow approval test

**Base:** r15/plan a27606f. **Change:** test only. `lib/` and `server.js` are untouched. **Node:** v24.20.0. **Host:** Darwin arm64, 10 CPUs.

## AC-to-test matrix
| AC | Test file | Test (level) | Result |
| --- | --- | --- | --- |
| AC1 / I1 | `test/approval-race-clock-unit.test.js` | `233 unit (AC1): the controlled clock moves the injected now and fires mocked expiry timers only when it reaches them` (unit) | pass |
| AC1 / I1 | `test/approval-race-clock-unit.test.js` | `233 unit (AC1): the proposal recorded barrier hands out ids in proposal order once each is decidable` (unit) | pass |
| AC1 / I1 | `test/approval-race-clock-unit.test.js` | `233 unit (AC1): the sweep deadline boundary: pending just before the deadline, due at it, and refused after` (unit) | pass |
| AC1 / I1 | `test/approval-race-clock-unit.test.js` | `233 unit (AC1): the in-process timer boundary: one millisecond early nothing settles, at the deadline it expires once` (unit) | pass |
| AC1 / I1 | `test/agent-workflow-integration.test.js` | `17 integration AC3 (#233 AC1): reject, cancellation and expiry each settle once with a durable terminal and no mutation` (integration, SQLite) | pass |
| AC2 / I2 | `test/agent-workflow-integration.test.js` | `17 integration AC3 (#233 AC2): approve before expiry and expiry before approve each settle once, and the losing decision changes nothing` (integration, SQLite) | pass |
| AC2, AC3 / I2, I3 | `test/approval-race-e2e.test.js` | `233 e2e (AC2/AC3): chat turns through the HTTP approval endpoint settle once in both race orders, and the loser changes nothing` (e2e, `/api/chat` + `/api/actions/:id/approve`, scripted model) | pass |
| AC3 / I3 | evidence | delayed observation (green.log) and 250 loaded trials (trials.log) | pass |

## Red to green
- **Red** (`evidence/red.log`): the unchanged old test passes alone (1/1) and fails with `Error: timed out waiting for three proposals` under `VET_DELAY_COUNT=1 node --import ./specs/233-deterministic-approval-race/evidence/delay-observation.mjs --test --test-name-pattern="approve-versus-expiry race" test/agent-workflow-integration.test.js` (0 pass, 1 fail), and again with `VET_DELAY_COUNT=all`. This is the issue's reproduction, and it also serves as the mutation check: reintroducing the timing window brings the failure back.
- **Green** (`evidence/green.log`): `node --import …/delay-observation.mjs --test test/approval-race-clock-unit.test.js test/agent-workflow-integration.test.js test/approval-race-e2e.test.js` with `VET_DELAY_COUNT=0`, `1` and `all`: 12 tests, 12 pass, 0 fail each time.

## AC3 loaded repeat runs (`evidence/trials.log`)
Load: 12 `node -e 'for (;;) {}'` busy loops on 10 CPUs for the whole run, with one fresh `node --test` process per trial running the three files (12 tests per trial).
```sh
bash specs/233-deterministic-approval-race/evidence/trials.sh loaded 150 12 test/approval-race-clock-unit.test.js test/agent-workflow-integration.test.js test/approval-race-e2e.test.js
# label=loaded trials=150 pass=150 fail=0 first_failure=none busy_loops=12 seconds=624
VET_DELAY_COUNT=all bash specs/233-deterministic-approval-race/evidence/trials.sh loaded-delayed 100 12 --import ./specs/233-deterministic-approval-race/evidence/delay-observation.mjs test/approval-race-clock-unit.test.js test/agent-workflow-integration.test.js test/approval-race-e2e.test.js
# label=loaded-delayed trials=100 pass=100 fail=0 first_failure=none busy_loops=12 seconds=386
```
No failure occurred, so there is no `first-failure-*.log`.

## Verification
- `npm test` without PostgreSQL: 1593 tests, 1555 pass, 0 fail, 38 skipped (the PostgreSQL-only tests).
- `VET_PG_TEST_URL=<disposable PostgreSQL 16 in Docker, password from openssl rand -hex 16> npm test`, run twice: 1680 tests, 1680 pass, 0 fail, 0 skipped both times. The container was removed afterwards.
- `git diff --check`: clean.

## Findings
- No production defect. In every ordering the gate settled each proposal exactly once, and the losing decision returned false without writing anything.
- Outside scope (not changed): `test/agent-workflow-integration.test.js` still uses the 5 ms `waitFor` poll in its AC1 tests. Those gates have a 5 s TTL and nothing waits on expiry, so the slack is large (more than 10× even with the 400 ms delayed poll, green under the preload). `test/audit-history-e2e.test.js` uses a similar 10 ms poll against a 5 s TTL.
