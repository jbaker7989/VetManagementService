# #94 Displayed dose formula reproduces its own result

**Issue:** [#94](https://github.com/jbaker7989/VetManagementService/issues/94) · **Round:** 14 · **Priority:** P2 · **Points:** 2
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-14.md`, section "#94 Dose formula arithmetic". #94 owns `lib/rx/dose.js` and any formula rendering in `public/`.

## Story
As a veterinarian checking an Ask Rx dose by hand, as the label-dosing policy ("vet confirms") expects, I want every number in the displayed formula to multiply out to the displayed result, so that a correct calculation never looks wrong.

## Problem (confirmed)
`calculateDose` multiplies the label rate by the exact weight in pounds (kg × 2.20462) but prints the weight rounded to 0.1. For a 30 kg dog and carprofen "2 mg per pound (/lb) of body weight once daily" it shows `2 mg/lb × 66.1 lb = 132.3 mg once daily.`, but 2 × 66.1 = 132.2. The 132.3 is 2 × 66.1386. Per-kg doses have the same defect for weights with more than one decimal (12.34 kg is shown as 12.3 kg).

## Acceptance criteria
Issue criteria verbatim (I1, I2), followed by the round plan's traceable criteria (AC1, AC2). AC*n* refines I*n*.

- **I1** The formula shows the conversion explicitly, for example `30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg`. Alternatively, show the weight at enough precision that the displayed product rounds to the displayed result.
- **I2** Property test: for every fixture and a range of weights, re-evaluating the shown formula (displayed numbers only) gives the displayed result to 0.1 mg.

- **AC1** The formula shows the conversion explicitly, for example `30 kg × 2.20462 = 66.14 lb; 2 mg/lb × 66.14 lb = 132.3 mg`. Alternatively, it shows the weight with enough precision that the displayed product rounds to the displayed result.
  - **AC1a** Choose in `plan.md`, preferring the explicit conversion because a vet can check every step.
  - **AC1b** Per-kg doses need no conversion, but the same arithmetic property must hold.
  - **AC1c** Ranges (min–max) show both ends consistently.
- **AC2** A property test: for every label fixture and a range of weights, re-evaluating the shown formula using only the displayed numbers gives the displayed result to 0.1 mg.
  - **AC2a** Include the weights where rounding bites, such as 30 kg, and edge weights at the minimum and maximum accepted values.
  - **AC2b** The calculated dose itself (`minMg` and `maxMg`) must not change.

## Out of scope
- Changing which weights `calculateDose` accepts, the rounding of `minMg`/`maxMg`, or tablet suggestions.
- The Ask Rx card layout. `public/rx.js` prints `phase.formula` verbatim and needs no change.
