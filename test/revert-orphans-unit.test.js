// #90 UNIT: the pure revert guards in lib/revertGuards.js. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  VISIT_REVERT_PRESCRIPTION_ACTION, VISIT_REVERT_PRESCRIPTION_REVISION, orphanRefusal, referencingVisits, removalRefusal, removedMedications,
} from "../lib/revertGuards.js";

test("#90 unit: referencingVisits finds every visit that points at the patient, and nothing else", () => {
  const visits = [{ id: "v1", patientId: "p1" }, { id: "v2", patientId: "p2" }, null, { id: "v3", patientId: "p1" }, { id: "v4" }];
  assert.deepEqual(referencingVisits("p1", visits), ["v1", "v3"]);
  assert.deepEqual(referencingVisits("p9", visits), []);
  assert.deepEqual(referencingVisits("p1", undefined), []);
});

test("#90 unit: removedMedications lists every entry of a deleted visit, saved or not, and nothing for a kept visit", () => {
  const saved = { name: "Synthetic A", prescribedAt: "2026-12-01T10:00:00.000Z" };
  const draft = { name: "Synthetic Draft" };
  const visit = { id: "v1", patientId: "p1", medications: [saved, null, draft] };
  assert.deepEqual(removedMedications(visit, null), [
    { visitId: "v1", patientId: "p1", index: 0, name: "Synthetic A", prescribedAt: saved.prescribedAt, medication: saved },
    { visitId: "v1", patientId: "p1", index: 2, name: "Synthetic Draft", prescribedAt: null, medication: draft },
  ]);
  assert.deepEqual(removedMedications(visit, { id: "v1", medications: [] }), [], "a revert that keeps the visit is #53's guard, not this one");
  assert.deepEqual(removedMedications({ id: "v1", medications: [] }, null), []);
  assert.deepEqual(removedMedications({ id: "v1" }, null), []);
  assert.deepEqual(removedMedications(null, null), []);
});

test("#90 unit: refusals carry stable codes, 409, and tell the operator the only way forward", () => {
  const orphan = orphanRefusal("Reverting change c1", "p1", ["v1", "v2"]);
  assert.deepEqual([orphan.code, orphan.status, orphan.expose], ["REVERT_PATIENT_HAS_VISITS", 409, true]);
  assert.match(orphan.message, /would delete patient p1, but 2 visits \(v1, v2\) still reference it; nothing was changed/);
  assert.match(orphan.message, /--force does not override this\. Revert or reassign those visits first/);
  assert.match(orphanRefusal("x", "p1", ["a", "b", "c", "d", "e", "f"]).message, /\(a, b, c, d, e, \.\.\.\)/);

  const removal = removalRefusal("Reverting change c2", "v1", [{}]);
  assert.deepEqual([removal.code, removal.status], ["PRESCRIPTION_RETENTION", 409]);
  assert.match(removal.message, /would delete visit v1 and its 1 medication entry; nothing was changed/);
  assert.match(removal.message, /--remove-prescriptions --reason "<why>" \(10 to 500 characters\)/);
  assert.match(removalRefusal("x", "v1", [{}, {}]).message, /2 medication entries/);

  assert.equal(VISIT_REVERT_PRESCRIPTION_ACTION, "visit.revert_prescription_removed");
  assert.equal(VISIT_REVERT_PRESCRIPTION_REVISION, "visit_revert_prescription");
});
