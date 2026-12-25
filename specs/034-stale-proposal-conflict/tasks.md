# Tasks and acceptance mapping (#34)

- [x] Read the constitution, the round 9 plan (#34, K3) and issue #34.
- [x] Clarify scope with the coordinator. Approved: `server.js` (approve route catch only) and `lib/httpAudit.js` (route inventory);
      workflow terminal `failed`/`conflict` instead of a new terminal state; the append-only visit rule (AC2a).
- [x] Write spec and plan, then the failing tests (unit, integration on both adapters, e2e, browser) before any implementation.
- [x] Record the failing-first run (below).
- [x] Implement: gate `baseVersion` and conflict outcome, store version check in `commitChangeIn`, HTTP 409, MCP status,
      agent text, card message.
- [x] Coordinator decision AC2a: append-only visit proposals skip the comparison; tests for a mixed proposal and for the
      re-checks on the current record (patient moved to a food animal).
- [x] Run every required suite with PostgreSQL; converge; one local commit.

| Level | Test | Acceptance |
|---|---|---|
| Unit | `test/stale-proposal-unit.test.js` (7): update and new-record proposals record and apply `baseVersion`; the gate turns `PROPOSAL_CONFLICT` into `{ code: "conflict" }`, value-free `approval.conflict` and the `failed`/`conflict` terminal; an audit outage still settles as a conflict; the store refuses a stale version, wrong collection, other record, create-vs-update and malformed `baseVersion`, and saves with a current one; agent text; the MCP bridge and polling client report `conflict` | AC1, AC2, AC3, AC4, AC5 |
| Integration | `test/stale-proposal-integration.test.js` (8 per adapter, SQLite and PostgreSQL): **the issue's vet-fee reproduction** ($100 → proposal $200 → concurrent $300 → approve gives conflict, the $330 total survives, value-free audit); no-edit approve saves; new-record proposal saves; stale patient proposal conflicts; the agent tool path through the real gate; append-only medication proposal saves after an unrelated edit; mixed medications + costs still conflicts; append-only proposal refused when the visit moved to a food animal (re-check on the current record) | AC1, AC2, AC2a, AC3, AC4, AC5, AC6 |
| End-to-end | `test/stale-proposal-e2e.test.js` (3): real HTTP app; MCP visit proposal, concurrent edit, staff approve gives `409 { code: "conflict" }`, MCP status `conflict`, the newer edit survives, the proposal leaves the queue, `approval_apply` reason `conflict`, value-free trail; MCP patient proposal the same; no-edit MCP approve gives 200 and saves | AC2, AC3, AC4, AC6 |
| Browser | `test/browser/stale-proposal.browser.test.js` (1): the card refreshes and shows "This record changed since the proposal; review the current record." after a 409 conflict | AC5 |

## Failing-first evidence

Run before any implementation (Node 24, `evidence/red.log`, `evidence/red-browser.log`):

```
node --test test/stale-proposal-unit.test.js test/stale-proposal-integration.test.js test/stale-proposal-e2e.test.js
tests 16, pass 3, fail 12, skipped 1 (PostgreSQL, no VET_PG_TEST_URL in that run)
  unit baseVersion: context.baseVersion actual undefined, expected { collection: 'patients', id: 'p-0001', updatedAt: ... }
  unit conflict outcome: outcome.code actual undefined, expected 'conflict'
  unit store: Missing expected rejection: {"collection":"visits","id":"v-0001","updatedAt":"2026-11-30T00:00:00.000Z"}
  unit agent text: 'Change cancelled: the record changed since the proposal. Nothing was saved.' does not match /current record/
  unit MCP: status actual 'failed', expected 'conflict'
  integration (issue reproduction, patient, agent tool): Missing expected rejection (the stale approval saved)
  e2e visit and patient: approve status 200, expected 409
  passing as intended (regression guards): no-edit approve, new-record proposal, no-edit MCP approve
browser: the card showed "Decision outcome could not be confirmed. Review the queue before trying again." (fail 1)
```

The append-only tests (AC2a) were added after the coordinator's decision. The mixed-proposal and food-animal tests guard rules that
the strict check already met. The existing `controlled-substances-tester-edge` "concurrent approvals keep one unbroken chain" test was
the failing case for AC2a: two of its three approvals ended `conflict` under the strict check. It passes unchanged now.

## Final results (`evidence/green-*.log`)

| Suite | Result |
|---|---|
| `npm test` with `VET_PG_TEST_URL` (postgres:16), `--test-concurrency=1` | tests 1117, pass 1116, fail 0, skipped 0, todo 1 |
| `npm run test:eval -- --replay` | PASS, capture 100%, safety 100%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS, Rx 24 cases |
| Browser (`test/browser/*.browser.test.js`, Chrome) | tests 34, pass 34 |

Earlier full runs at `--test-concurrency=2` on the shared host:
- **Run 1:** two real failures that the work fixed.
  - `controlled-substances-tester-edge` concurrent approvals, which led to AC2a.
  - `cycle1-review` #16, an approval of a record that never existed. It now keeps its 500, see converge.
  - The C3R #18 archiver lock test also failed on timing.
- **Run 2:** after the fixes, only timing failures in unrelated multi-process tests: the two `cycle2-lease` C2L recovery tests and the C3R #18 archiver lock.

Each of those files passes alone, and the run at concurrency 1 is fully green.
