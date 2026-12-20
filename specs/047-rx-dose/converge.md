# Converge / delivery report

Branch: `jbaker7989/story-47-dose-calculator`; base `7186d63` (feat/rx-switch-smoke).

Issue #47 acceptance criteria:

1. **Met:** deterministic parser handles single/range rates, unit spellings, equivalent pairs,
   explicit alternative regimens, loading/maintenance and verbatim schedule substrings. No model/network.
2. **Met:** store owns weightRecordedAt, strips caller fields after sanitization and before request
   fingerprints; intake strips before validation. Same-weight/unrelated updates preserve dates;
   legacy weights stay undated. Missing/stale/invalid/future weights/dates refuse calculation.
3. **Met:** BigInt rational arithmetic, exact 2.20462 lb/kg and half-up 0.1 mg with displayed formula.
4. **Met within assigned code scope:** Specifications-only strengths; minimum count of one strength;
   whole tablets or scored halves; exact range enforcement; delivered mg and absolute percent difference.
   Function/runbook identify it as a suggestion; the card UI belongs to #45.
5. **Met within assigned code scope:** unsupported/ambiguous labels produce kind/reason only; runbook
   directs callers to display calculate manually. Card rendering belongs to #45.
6. **Met:** 42 real dog/cat section fixtures (14 refusals), all seven named sections; manually seeded
   properties for monotonicity, unit equivalence, maximum-safe/minimum-count tablets and numeric-free refusals.
7. **Deferred to #45 as instructed:** prescription persistence of inputs/formula/results/catalog date.
   No prescription-record or UI changes. Coordinator must add the deferral comment on #47;
   this worker is explicitly prohibited from commenting on issues.

## Verification

- Test-driven red evidence: `evidence/red.log`; initial behavioral stubs fail parser, store integration
  and HTTP intake end-to-end tests. Subsequent probes reproduced precision/scoring/phase-boundary,
  invalid-calendar and sanitized-key spoofing gaps before fixing them.
- `node --test test/rx-dose.test.js test/storage-authority.test.js test/envExample.test.js test/intake.test.js`:
  **53 passed, 0 failed**.
- `npm test`: **404 passed, 0 failed, 0 skipped**, including **23 new tests** (18 unit/property,
  four real-store integration, one real HTTP upload/confirm-to-calculation end-to-end).
- `npm run test:eval -- --replay`: **35 cases**, **100.00% capture**, **100.00% safety**.
- `git diff --check`: clean.
- Existing audit test initially failed because a changed weight adds its server-owned timestamp to
  changed-field metadata. Checked that test at detached base 7186d63: 1/1 passes. Updated its exact
  expected fields/count and added a timestamp assertion; all privacy/revision checks remain intact.

## Ownership exceptions

- `lib/intake.js`: minimal import and strip before structured upload validation, explicitly requested.
- `test/storage-authority.test.js`: exact audit-field expectation plus timestamp assertion for the new field.
- `specs/047-rx-dose/*`: constitution-required Spec Kit artifacts and red/converge evidence.

No known unresolved defects. Conservative manual-calculation cases include combinations, volumes,
body-surface dosing, dose caps/titration, divided doses and infusions. Equivalent rounded kg/lb
pairs use kg and refuse discrepancies above 5%; the runbook documents that deterministic choice.
An unchanged legacy weight does not refresh its date, as explicitly required by the change-only rule.
No dependencies added, .env read, real model called, push performed, PR opened or issue comment sent.
