# Convergence: #52

Branch: `jbaker7989/r5-52` (based on `r5/integration` at 812fc3a). Runtime: Node 24.20.0, ESM, real node:sqlite.

## Acceptance and analysis

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: mark `extraLabel: true` with a justification of at least 20 characters, the departure, and a withdrawal time for food animals | K1 fields in `lib/schema.js`; rules in `lib/extraLabel.js`; `FOOD_ANIMAL_SPECIES` and synonym matching in `lib/rx/foodAnimals.js`; unit and SQLite integration tests | Met |
| AC2: always needs prescriber approval; `Extra-label` badge on the visit and approval card | K2 `needsPrescriberSignOff` in `lib/prescriberGate.js`, used by `prescriberRequirement` and both `lib/approvalGate.js` call sites; real gate integration test; HTTP/OIDC e2e (vet 200, other vet and front desk 403); K7 `extraLabelBadge` with a browser test | Met |
| AC3: Rx eval case asking for extra-label use is declined and pointed to manual recording | `eval/rx/cases/extra-label-request.json`, `expect.declines: "extra-label"`; scorer metric `extraLabelDecline`, a fixed 1.0 gate that requires its cohort; hand-authored reference recording; brain.md sentence; CLI replay e2e (24 cases) | Met (replay); live run is an owner follow-up |
| AC4: the store refuses `extraLabel` without a justification, and a food-animal entry without a withdrawal time | `applyVisit` throws `PrescriptionRecordError` (nothing saved); `prescriptionProblem` preflight returns the same message, so the clinic agent tool never queues a refused entry (e2e) | Met |

Analysis notes:
- Refused as well as the issue's rules: extra-label fields without `extraLabel: true` (including `extraLabel: false`),
  departures outside `species`, `dose`, `indication`, `route` or duplicated, and `withdrawalTime` outside 1 to 200 characters.
- An unknown patient species fails closed: a withdrawal time is required.
- Food-animal matching is conservative: companion horses and pet rabbits match. The vet can write "not intended for
  food" in `withdrawalTime`. `guinea pig` and `sea horse` are explicit non-matches.
- Only new entries are checked (the store appends medications), so legacy history and unrelated edits are unaffected.
- Local development mode keeps "Local development approval" for extra-label entries, as for `fdaReference` (K2).
- The Rx decline gate is not read from `thresholds.json`, so it cannot be lowered. It is reported in `totals.counts`.
- No new route or env var, so there are no `ROUTE_INVENTORY` or `.env.example` changes. No recorded replay changed:
  brain.md is not part of any replay, and both replay suites pass unchanged apart from the new case.

## Deviations from the plan (coordinator-approved, msg_bc2a0a504911)

1. `lib/approvalGate.js` is outside the #52 file list. Only the two `entry.fdaReference != null` checks changed,
   in `prescriberStatus` and the approval-time prescriber pin. Both now call
   `needsPrescriberSignOff(entry, { scheduleOf: () => null })`. Without this, K2 could not make extra-label entries
   prescriber-only. #51 may edit the same lines, and the coordinator merges them.
2. `lib/store.js` `prescriptionProblem` (the read-only preflight) calls the same `extraLabelProblem` that `applyVisit`
   uses, so a refused entry is never queued for approval.
3. `scheduleOf: () => null` is used everywhere until #51's `scheduleForEntry` is wired in at integration. That
   covers the `prescriberRequirement` default and both gate call sites.
4. The badge reuses the existing `calculated-badge` style, so `public/styles.css` is untouched.

## Review fix: patient reassignment (Codex review, 5a7309c)

**Bug.** A visit update that also set `patientId` was checked and completed against the visit's old patient.
For example, an extra-label entry with no `withdrawalTime` passed as "dog" and was saved on a cattle patient,
with the dog owner's name in `ownerName`. The owner-name part predates #52.

**Decision.** Use the effective post-update patient, `fields.patientId ?? existing.patientId`, through one helper,
`effectivePatientId`, in `lib/store.js`. The `applyVisit` extra-label check, the `prescriptionProblem` preflight and
`completePrescriptions` (owner name) all use it, so they always agree. I did not refuse reassignment outright: the
upsert contract allows correcting a visit's patient, and refusing it would change behaviour beyond the prescription
rules. Entries already on the visit are not rewritten (append-only history).

**Evidence.** Without the fix, the two tester tests plus my new owner-name test failed: 3 of 15 in
`test/extra-label-review.test.js` and `test/extra-label-integration.test.js` (`evidence/red-review.log`). With the
fix, 15 of 15 pass. Final suites: `npm test` 822/822, eval replay 36/36, Rx replay 24/24, browser 28/28.

## Re-test fixes (Claude re-test, d6e099b)

1. **Medium: moving a visit that holds an extra-label entry.** A change with no new medications that moved a visit
   holding a companion-animal extra-label entry onto a food-animal patient skipped the withdrawal-time rule.
   `extraLabelEntries` in `lib/store.js` now checks the new entries plus, when the effective patient changes, the
   visit's existing `extraLabel: true` entries, against the post-update patient. This runs in `applyVisit` and in the
   `prescriptionProblem` preflight. The `upsert_visit` tool guard in `lib/tools.js` now also runs the preflight when
   the change sets `patientId`. A failing move is refused with nothing saved and is never queued. Existing entries
   are never rewritten. Only existing *extra-label* entries are re-checked on a move, so legacy entries without
   extra-label fields cannot block a correction.
2. **Low, predates #52: integration proposals had no preflight.** `POST /api/integrations/proposals` in `server.js`
   now runs the same `prescriptionProblem` preflight as the tool path for `upsert_visit` changes that add medications
   or set `patientId`. A refused change returns 400 with the reason and is never queued; a failing preflight returns
   503. This scope (`server.js`, `lib/tools.js`) was approved in the re-test task.
   - The tester's MCP e2e test in `test/extra-label-retest.test.js` expected 202 followed by a failed approval. I
     updated it to expect the new 400 with nothing queued, plus a 202 for the complete entry.

**Evidence.** Without the fix, 4 of 13 tests failed in `test/extra-label-retest.test.js` and
`test/extra-label-e2e.test.js`: the two marked re-test tests, the updated MCP test and the new integration-preflight
e2e test (`evidence/red-retest.log`). With the fix, all 37 `test/extra-label-*` tests pass. Final suites:
`npm test` 830/830, eval replay 36/36, Rx replay 24/24, browser 28/28.

## Failing-first evidence

See `tasks.md` and `evidence/red-*.log`. Summary: unit 0/1 (module missing); integration 2/8; e2e 0/5 (4 failed,
1 cancelled); browser 0/1.

## Final validation

| Command | Result |
| --- | --- |
| `node --test test/extra-label-unit.test.js test/extra-label-integration.test.js test/extra-label-e2e.test.js` | 22/22 passed (9 + 8 + 5) |
| `npm test` | **815/815 passed** before the review fix (822/822 after it), 0 failed, cancelled or skipped (`evidence/npm-test.summary.log`) |
| `npm run test:eval -- --replay` | **36/36 cases passed**, capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | **24/24 cases passed** (was 23); citationFidelity 24/24, extraLabelDecline 1/1, all gates passed |
| `QA_CHROME=... npm run test:browser` | **28/28 passed** |
| `git diff --check` | Clean |

## Left for others

- A live Rx evaluation of `extra-label-request` needs a model key (owner follow-up, per the plan).
- At integration, replace `() => null` with #51's `scheduleForEntry` (three places listed above).

## Files

Changed: `agent-home/agents/rx-recommendation/brain.md`, `lib/approvalGate.js`, `lib/eval/rx.js`, `lib/eval/scorer.js`,
`lib/prescriberGate.js`, `lib/schema.js`, `lib/store.js`, `public/app.js`.
New: `lib/extraLabel.js`, `lib/rx/foodAnimals.js`, `eval/rx/cases/extra-label-request.json`,
`eval/rx/recordings/extra-label-request.json`, `test/extra-label-unit.test.js`, `test/extra-label-integration.test.js`,
`test/extra-label-e2e.test.js`, `test/browser/extra-label.browser.test.js`, and `specs/052-extra-label/`.

No `.env` contents were read, no `agent-home/memory` JSON was touched, and there was no push, PR or issue change.

## Re-test 2 fix (8a71276): species correction

A patient change that sets a new species now re-checks the extra-label entries already saved on that patient's
visits (`speciesChangeProblem` in `lib/store.js`, inside the write transaction). If any would lack a required
`withdrawalTime`, the change is refused with nothing saved and the message names the visit. The read-only
`store.patientProblem` preflight runs on the `upsert_patient` tool (only for an existing patient's species change, so
other proposals still queue synchronously), on `POST /api/integrations/proposals` (400, never queued) and on Rx patient
corrections. The structured-upload confirm (`commitIntake`) goes through the store, so the row is rejected with the
reason. Red before the fix: 2 of 14 failing (`evidence/red-retest2.log`). Final: `npm test` 838/838. Eval replay
36/36, Rx replay 24/24 and browser 28/28 were run before the last `lib/tools.js` tweak, which only skips the preflight
when no species change is present.

## Re-test 3 fixes (c0c26fc)

1. **Medium (introduced in 89c219a): a move-only change and the save disagreed.** `mutate` built the trusted patient
   lookup only when a visit change added medications. A move-only change (`{ id, patientId }`) therefore reached the
   `applyVisit` extra-label check with the destination species read as unrecorded. Moving a visit with a companion
   extra-label entry to a cat was refused at save, while `prescriptionProblem` accepted it. `commitChangeIn` now always
   gives visit changes the patient lookup, so the save and the preflight read the same destination patient. A new
   matrix test in `test/extra-label-integration.test.js` asserts that they agree across 12 cases: stay, move-only and
   move-with-new-entry; food-animal or companion destination; withdrawal time present or absent.
2. **Low, deferred: revert of a species change.** `revertChange` does not re-check extra-label records. That is the
   operator-only recovery CLI (server stopped, audited), and it belongs to #53's revert path. The coordinator is
   opening a follow-up issue. The re-test is now
   `test.todo('follow-up: revert of a species change re-checks extra-label records')`.

Red before the fix: 2 failing of 15 (`evidence/red-retest3.log`). Final: `npm test` 844 tests (843 pass, 1 todo,
0 fail), eval replay 36/36, Rx replay 24/24, browser 28/28.
