// #245: synthetic patient, owner and visit values for operational-log privacy tests. Every value is invented and
// distinctive, so a substring search of captured log output proves whether any of them leaked.
export const SEED_PATIENT = Object.freeze({
  id: "p-syn-0245", name: "Pickle Testcase", species: "dog", breed: "Synthbreed Hound",
  owner: { name: "Ann Synthetic", phone: "555-0145", email: "ann.synthetic@example.test", address: "245 Fixture Lane" },
});

// A normal patient edit: renames the pet and updates its owner's contact details and clinical text.
export const PATIENT_EDIT = Object.freeze({
  id: "p-syn-0245",
  name: "Pickle Testcase Renamed",
  breed: "Synthbreed Hound Cross",
  allergies: "synthallergen-245 hives",
  currentMedications: "synthmed-245 twice daily",
  distinguishingCharacteristics: "synthetic star marking on left ear",
  owner: { name: "Ann Synthetic", phone: "555-0146", email: "ann.synthetic2@example.test", address: "246 Fixture Lane" },
});

export const FIND_BY_NAME = Object.freeze({ name: "Pickle Testcase", ownerName: "Ann Synthetic" });

export const VISIT_EDIT = Object.freeze({
  patientId: "p-syn-0245",
  reasonForVisit: "synthetic limp after fixture walk",
  diagnosis: "synthdx-245 sprain",
  treatmentLog: [{ performedBy: "staff-1", note: "synthnote-245 rest" }],
});

// Free text for an intake upload (not CSV or JSON), so it runs an intake agent turn.
export const INTAKE_TEXT = "Ann Synthetic called about Pickle Testcase: synthetic limp after fixture walk, phone 555-0145.";

// Substrings that must never appear in operational output. Ids are included: no argument value is logged.
export const SYNTHETIC_VALUES = Object.freeze([
  "p-syn-0245", "Pickle", "Testcase", "Synthbreed", "synthallergen", "synthmed", "star marking", "Ann Synthetic",
  "555-0145", "555-0146", "ann.synthetic", "Fixture Lane", "synthetic limp", "fixture walk", "synthdx", "synthnote",
]);

export function leakedValues(text, values = SYNTHETIC_VALUES) {
  return values.filter((value) => text.includes(value));
}
