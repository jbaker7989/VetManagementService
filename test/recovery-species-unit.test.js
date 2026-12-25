// #131 UNIT: the post-operation species evaluator for recovery (lib/speciesGuard.js) and its value-free refusal.
// The evaluator applies #52's extra-label rule (lib/extraLabel.js) to the visits exactly as they would be after a
// revert or snapshot restore. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PRESCRIPTION_FORCE_SPECIES_ACTION, PRESCRIPTION_FORCE_SPECIES_REVISION, speciesChangeProblem, speciesRecoveryProblems, speciesRefusal,
  visitExtraLabelProblem,
} from "../lib/speciesGuard.js";
import { PrescriptionRetentionError } from "../lib/prescriptionRetention.js";

const EXTRA = Object.freeze({
  name: "SyntheticSecretDrugName", dosage: "1 mg/kg", frequency: "daily", route: "oral", instructions: "",
  extraLabel: true, extraLabelJustification: "Synthetic justification for a different indication.", extraLabelDeparture: ["indication"],
  prescribedAt: "2026-12-01T10:00:00.000Z",
});
const WITHDRAWAL = Object.freeze({ ...EXTRA, withdrawalTime: "Synthetic 28 day meat withdrawal" });
const LABELED = Object.freeze({ name: "Synthetic labeled drug", dosage: "1 mg/kg", prescribedAt: "2026-12-01T10:00:00.000Z" });
const patient = (id, species) => ({ id, name: `SyntheticName-${id}`, species, owner: { name: "SyntheticOwnerName" } });
const visit = (id, patientId, medications) => ({ id, patientId, status: "checked-in", medications });
const ids = (affected) => affected.map((a) => a.visitId);

test("#131 unit: a species change that the post-operation visits cannot satisfy is reported per visit", () => {
  const visits = [visit("v1", "p1", [EXTRA]), visit("v2", "p1", [LABELED, EXTRA]), visit("v3", "p2", [EXTRA])];
  const current = { patients: [patient("p1", "dog"), patient("p2", "dog")], visits };
  const proposed = { patients: [patient("p1", "cattle"), patient("p2", "dog")], visits };
  const affected = speciesRecoveryProblems(current, proposed);
  assert.deepEqual(ids(affected), ["v1", "v2"], "several visits of the changed patient, in visit order; the other patient is untouched");
  assert.deepEqual(affected[1], { visitId: "v2", patientId: "p1", entries: [EXTRA] }, "only the extra-label entries are carried");
  // Same answer as #52's normal-path rule for the same change.
  assert.match(speciesChangeProblem(patient("p1", "dog"), { species: "cattle" }, visits), /Species change refused: visit v1 /);
  assert.equal(speciesChangeProblem(patient("p1", "dog"), { species: "dog" }, visits), null);
  assert.match(visitExtraLabelProblem(visits[0], "goat"), /withdrawalTime/);
  assert.equal(visitExtraLabelProblem(visits[0], "cat"), null);
});

test("#131 unit: valid outcomes are not reported (non-food, valid withdrawal, unchanged, labeled only)", () => {
  const dogToCat = { patients: [patient("p1", "cat")], visits: [visit("v1", "p1", [EXTRA])] };
  assert.deepEqual(speciesRecoveryProblems({ patients: [patient("p1", "dog")], visits: dogToCat.visits }, dogToCat), []);
  const withdrawal = { patients: [patient("p1", "cattle")], visits: [visit("v1", "p1", [WITHDRAWAL])] };
  assert.deepEqual(speciesRecoveryProblems({ patients: [patient("p1", "dog")], visits: withdrawal.visits }, withdrawal), []);
  const labeled = { patients: [patient("p1", "cattle")], visits: [visit("v1", "p1", [LABELED])] };
  assert.deepEqual(speciesRecoveryProblems({ patients: [patient("p1", "dog")], visits: labeled.visits }, labeled), []);
  // A state the operation does not change is never re-judged, even if it does not meet the rules today.
  const legacy = { patients: [patient("p1", "cattle")], visits: [visit("v1", "p1", [EXTRA])] };
  assert.deepEqual(speciesRecoveryProblems(legacy, structuredClone(legacy)), []);
  // A null and an absent species are the same species.
  const nullSpecies = { patients: [{ ...patient("p1", null) }], visits: [visit("v1", "p1", [WITHDRAWAL])] };
  const absent = { patients: [{ id: "p1", name: "SyntheticName" }], visits: nullSpecies.visits };
  assert.deepEqual(speciesRecoveryProblems(nullSpecies, absent), []);
});

test("#131 unit: new, moved, changed or orphaned visits are judged against their post-operation patient", () => {
  const current = { patients: [patient("p1", "dog"), patient("p2", "cattle")], visits: [visit("v1", "p1", [EXTRA])] };
  // A visit the restore brings back, on a food-animal patient.
  assert.deepEqual(ids(speciesRecoveryProblems(current, { patients: current.patients, visits: [...current.visits, visit("v9", "p2", [EXTRA])] })), ["v9"]);
  // A visit moved back to the food-animal patient.
  assert.deepEqual(ids(speciesRecoveryProblems(current, { patients: current.patients, visits: [visit("v1", "p2", [EXTRA])] })), ["v1"]);
  // A visit whose patient is missing after the operation fails closed (species unrecorded).
  assert.deepEqual(ids(speciesRecoveryProblems(current, { patients: [patient("p2", "cattle")], visits: current.visits })), ["v1"]);
  // Review finding 1: a withdrawal time does not make a missing patient safe; it still fails closed.
  const withdrawalOrphan = { patients: [patient("p2", "cattle")], visits: [visit("v1", "p1", [WITHDRAWAL])] };
  assert.deepEqual(speciesRecoveryProblems({ ...current, visits: withdrawalOrphan.visits }, withdrawalOrphan), [{ visitId: "v1", patientId: "p1", entries: [WITHDRAWAL] }]);
  // ... also when the restored visit points at a patient id that exists in neither state, or has no patient id.
  assert.deepEqual(ids(speciesRecoveryProblems(current, { patients: current.patients, visits: [visit("v8", "p-none", [WITHDRAWAL]), { id: "v7", medications: [WITHDRAWAL] }] })), ["v8", "v7"]);
  // An orphan the operation leaves exactly as it is today is not re-judged.
  const orphan = { patients: [], visits: [visit("v1", "p-gone", [WITHDRAWAL])] };
  assert.deepEqual(speciesRecoveryProblems(orphan, structuredClone(orphan)), []);
  // Changed extra-label entries on the same food-animal patient are re-checked.
  const cattle = { patients: [patient("p2", "cattle")], visits: [visit("v2", "p2", [WITHDRAWAL])] };
  assert.deepEqual(ids(speciesRecoveryProblems(cattle, { patients: cattle.patients, visits: [visit("v2", "p2", [EXTRA])] })), ["v2"]);
  // Malformed shapes never throw: non-array medications and non-object entries are not extra-label records.
  const odd = { patients: [patient("p2", "cattle")], visits: [{ id: "v3", patientId: "p2", medications: "x" }, { id: "v4", patientId: "p2", medications: [null, 7] }] };
  assert.deepEqual(speciesRecoveryProblems({ patients: [], visits: [] }, odd), []);
  assert.deepEqual(speciesRecoveryProblems({}, {}), []);
});

test("#131 unit: the refusal is value-free, names only the visits, is bounded, and names the override", () => {
  const affected = (n) => Array.from({ length: n }, (_, i) => ({ visitId: `v-${i + 1}`, patientId: "p-secret-id", entries: [EXTRA] }));
  const one = speciesRefusal("Reverting change abc123", affected(1));
  assert.ok(one instanceof PrescriptionRetentionError);
  assert.deepEqual([one.code, one.status, one.expose], ["PRESCRIPTION_SPECIES", 409, true]);
  assert.match(one.message, /^Reverting change abc123 would leave visit v-1 with an extra-label record/);
  assert.match(one.message, /Nothing was changed\./);
  assert.match(one.message, /a visit whose patient is missing never meets them/);
  assert.match(one.message, /--force-prescription --reason "<why>" \(10 to 500 characters\)/);
  assert.match(one.message, /prescription\.force_species/);
  for (const value of ["SyntheticSecretDrugName", "p-secret-id", "cattle", "SyntheticName", "SyntheticOwnerName", "justification", "withdrawalTime"]) {
    assert.ok(!one.message.includes(value), `refusal must not contain ${value}`);
  }
  const five = speciesRefusal("Restoring snapshot s1", affected(5)).message;
  assert.match(five, /visits v-1, v-2, v-3, v-4, v-5 with/);
  assert.doesNotMatch(five, /more/);
  const six = speciesRefusal("Restoring snapshot s1", affected(6)).message;
  assert.match(six, /visits v-1, v-2, v-3, v-4, v-5 and 1 more with/);
  assert.doesNotMatch(six, /v-6/);
  // Duplicate ids are named once; ids that are not plain tokens are never echoed.
  const odd = speciesRefusal("Restoring snapshot s1", [{ visitId: "v-1" }, { visitId: "v-1" }, { visitId: "bad id <script>" }]).message;
  assert.match(odd, /visits v-1, unnamed visit with/);
  assert.doesNotMatch(odd, /bad id|<script>/);
  assert.equal(PRESCRIPTION_FORCE_SPECIES_ACTION, "prescription.force_species");
  assert.equal(PRESCRIPTION_FORCE_SPECIES_REVISION, "prescription_force_species");
});
