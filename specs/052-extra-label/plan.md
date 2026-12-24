# Plan and analysis: #52

Read the constitution, the round 5 plan (K1, K2, K7 and the #52 section) and issue #52 before planning.

## Design

- `lib/rx/foodAnimals.js` (new): `FOOD_ANIMAL_SPECIES` (frozen canonical list), a synonym table and
  `foodAnimalSpecies(species)` returning the canonical group or null. Normalisation: lowercase, collapse
  hyphens/underscores/whitespace, strip a trailing plural (`s`, `es`, `ies`), whole phrase first, then the
  final word (so "dairy cow" and "beef cattle" match). Explicit non-food exclusions for phrases whose last
  word collides (`guinea pig`, `sea horse`). `isFoodAnimalSpecies(species)` fails closed for a missing
  species.
- `lib/extraLabel.js` (new): `EXTRA_LABEL_FIELDS`, `EXTRA_LABEL_DEPARTURES` and
  `extraLabelProblem(medications, { species })` returning a single refusal message or null.
- `lib/schema.js`: the four optional K1 fields on `MedicationEntry`, with descriptions for the clinic agent
  (types, enum and maxima; the store enforces every rule, including minima, with clear messages).
- `lib/store.js`: `applyVisit` throws `PrescriptionRecordError` from `extraLabelProblem` using the trusted
  patient record's species; `prescriptionProblem` returns the same message (preflight, so a refused entry is
  never queued for approval).
- `lib/prescriberGate.js`: export `needsPrescriberSignOff`; `prescriberRequirement` filters with it and takes
  `scheduleOf` (default `() => null`).
- `lib/approvalGate.js`: `prescriberStatus` and the approval-time prescriber pin use the predicate.
- `public/app.js`: `extraLabelBadge(medication)` returns the badge markup (reusing the existing
  `calculated-badge` style); used in `addPrescriptions` and on the pending-action card.
- Rx eval: case schema accepts `expect.declines: "extra-label"`; `scoreRxCase` adds metric
  `extraLabelDecline` (valid, zero options, `noApprovedOption`, and the reason or a question mentions
  extra-label and manual recording). `summarizeRx` gates the metric at a fixed 1.0 (a safety gate, not a
  tunable threshold) and requires its cohort, so dropping the case fails the suite.

## Clarify / checklist / analyze

- Extra-label fields on entries without `extraLabel: true` are refused, not stripped, so a caller cannot
  record a justification that is never flagged.
- Only NEW entries are checked (the store appends), so legacy medication history is untouched.
- Unknown patient species: withdrawal time required (fails closed).
- Pet rabbits and companion horses are matched as food-animal species; the vet can state "not intended for
  food" in `withdrawalTime`. Conservative by design.
- Local development mode still approves via "Local development approval" (K2).
- No new route, env var or prompt-affecting recording change; existing Rx recordings are unaffected because
  replay uses stored responses.

## Scope note

`lib/approvalGate.js` is outside the plan's #52 file list; it hard-codes the `fdaReference` filter in
`prescriberStatus` and the approval pin, so K2 cannot hold without it. Coordinator approval requested.
`store.prescriptionProblem` is also outside "applyVisit validation only"; same request.
