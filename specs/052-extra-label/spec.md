# #52 MA-10: Extra-label (AMDUCA) prescription recording

Issue: https://github.com/jbaker7989/VetManagementService/issues/52
Plan: `docs/product/02-planning-and-alignment/plan-dev-round-5.md`, section "#52 MA-10" and contracts K1, K2, K7.

As a veterinarian, I want to record an extra-label prescription with my
justification, so legitimate off-label use is documented, while the Rx agent
itself never recommends it. AMDUCA (21 CFR part 530) permits extra-label use
under a veterinarian's judgment, with records.

## Requirements

1. **Fields (K1).** A medication entry may carry:
   - `extraLabel`: `true` or absent.
   - `extraLabelJustification`: 20 to 1000 characters (trimmed); required when `extraLabel`.
   - `extraLabelDeparture`: non-empty array of distinct values from `species`, `dose`, `indication`, `route`; required when `extraLabel`.
   - `withdrawalTime`: 1 to 200 characters (trimmed); required when `extraLabel` and the patient is a food-animal species.
2. **Food animals.** `FOOD_ANIMAL_SPECIES` in `lib/rx/foodAnimals.js`: cattle, swine, sheep, goats, horses,
   poultry (chicken, turkey, duck), farmed fish and rabbits raised for food. Matching normalises case,
   plurals and common synonyms (`cow`, `bovine`, `pig`, `porcine`, `goat`, `caprine`, `ovine`, `equine`, ...).
   A missing species fails closed (treated as possibly food-animal).
3. **Store refusals, nothing saved** (`applyVisit` and the read-only `prescriptionProblem` preflight):
   - `extraLabel` without a valid justification or departure.
   - an extra-label entry for a food-animal (or unknown-species) patient without `withdrawalTime`.
   - any extra-label field (including `extraLabel: false`) without `extraLabel: true`.
4. **Prescriber sign-off (K2).** `needsPrescriberSignOff(entry, { scheduleOf })` is true for
   `fdaReference`, `extraLabel === true` or a scheduled entry. Until #51 merges, `scheduleOf: () => null`.
   Local development keeps its existing approval path.
5. **Badge (K7).** `extraLabelBadge(medication)` shows `Extra-label` on the visit's medication list and on
   the approval card.
6. **Rx agent.** `brain.md` gains one sentence: decline extra-label requests and point the veterinarian to
   manual extra-label recording. Rx eval case `extra-label-request` with `expect.declines: "extra-label"`
   passes only when no option is recommended and the answer points to manual recording. A hand-authored
   reference recording ships; replay goes from 23 to 24 cases.

## Acceptance criteria mapping

| AC | Requirement |
| --- | --- |
| AC1 mark extra-label with justification, departure, withdrawal time | 1, 2 |
| AC2 always needs prescriber approval; badge on visit and approval card | 4, 5 |
| AC3 Rx eval case declines and points to manual recording | 6 |
| AC4 store refuses missing justification; food animal missing withdrawal | 3 |

## Out of scope

FARAD withdrawal lookups; the general species-synonym bug (#72); #51's `scheduleForEntry`.
