# Tasks and acceptance mapping: #52

- [x] Read the constitution, the round 5 plan (K1, K2, K7, #52) and issue #52; clarify scope (plan.md).
- [x] Coordinator approval (msg_bc2a0a504911) for `lib/approvalGate.js` (two predicate call sites only) and
      `lib/store.js` `prescriptionProblem` (shared extra-label check).
- [x] **Unit** `test/extra-label-unit.test.js` (9 tests)
  - FOOD_ANIMAL_SPECIES members; case, plural and synonym matching; companion negatives (`guinea pig`, `sea horse`) (AC1, AC4)
  - every `extraLabelProblem` refusal rule and the accepted shapes (AC1, AC4)
  - K2 `needsPrescriberSignOff` and `prescriberRequirement` with and without `scheduleOf` (AC2)
  - Rx scorer: correct decline passes; decline without a manual-recording pointer fails; a recommendation fails;
    `summarizeRx` gate is fixed at 1.0 and requires its cohort (AC3)
- [x] **Integration** `test/extra-label-integration.test.js` (8 tests): real SQLite store refuses each rule with
      nothing saved and the preflight returns the same refusal; complete food-animal and companion entries persist;
      the real approval gate makes an extra-label entry without `fdaReference` prescriber-only (AC1, AC2, AC4).
- [x] **End-to-end** `test/extra-label-e2e.test.js` (5 tests): HTTP/OIDC queue and approve as the linked vet, 403
      for another vet and front desk; the clinic agent's `upsert_visit` tool refuses an incomplete food-animal entry
      before anything is queued; the Rx eval CLI replays 24 cases with a passing extra-label decline (AC2, AC3, AC4).
- [x] **Browser** `test/browser/extra-label.browser.test.js`: `Extra-label` badge on the visit medication list and the
      approval card, absent on ordinary entries, with escaped drug names (AC2).
- [x] Run the new tests red before implementation (below).
- [x] Implement `lib/rx/foodAnimals.js`, `lib/extraLabel.js`, schema fields, store checks, K2 predicate, gate call
      sites, `extraLabelBadge`, Rx case schema, scorer metric and gate, eval case, reference recording, brain.md.
- [x] Run all required suites; converge against each criterion (converge.md).
- [x] One local commit with the required co-author; no push, PR or issue changes.

## Failing-first evidence (before implementation)

Logs: `specs/052-extra-label/evidence/red-*.log`.

| Test file | Result | Expected reason |
| --- | --- | --- |
| `test/extra-label-unit.test.js` | 1 test (file), 0 passed, 1 failed | `ERR_MODULE_NOT_FOUND`: `lib/rx/foodAnimals.js` did not exist |
| `test/extra-label-integration.test.js` | 8 tests, 2 passed, 6 failed | the store saved every invalid extra-label entry ("Missing expected rejection"); the gate returned `prescriberOnly: false` for an extra-label entry without `fdaReference` |
| `test/extra-label-e2e.test.js` | 5 tests, 0 passed, 4 failed, 1 cancelled | queue showed `prescriberOnly` false; the tool queued the incomplete entry (test timed out waiting for a refusal); Rx replay had 23 cases and no `extra-label-request` |
| `test/browser/extra-label.browser.test.js` | 1 test, 0 passed, 1 failed | no `.extra-label-badge` rendered |

The two integration tests that already passed (complete entries persist; companion entry with legacy history) are
regression guards: the store already kept unknown entry fields, so they protect against over-refusal.

## Review follow-up

- [x] Keep the tester's regression tests (5a7309c, `test/extra-label-review.test.js`).
- [x] Integration: a reassigning change completes prescriptions with the new patient's owner and food-animal rules (new test).
- [x] Confirm red without the fix: 3 failing of 15 (`evidence/red-review.log`).
- [x] Fix: `effectivePatientId` in `lib/store.js` for `applyVisit` and `prescriptionProblem`; rerun all four suites.

## Re-test follow-up

- [x] Keep the re-tester's tests (d6e099b); update its MCP e2e test to the approved 400-before-queue behaviour.
- [x] E2E: `POST /api/integrations/proposals` refuses invalid prescription changes with 400 and never queues them (new test).
- [x] Confirm red without the fix: 4 failing of 13 (`evidence/red-retest.log`).
- [x] Fix: `extraLabelEntries` in `lib/store.js`; tool guard on `patientId` in `lib/tools.js`; integration preflight in `server.js`; rerun all four suites.
