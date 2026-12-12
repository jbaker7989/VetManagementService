import test from "node:test";
import assert from "node:assert/strict";
import { validateStoredCollection } from "../lib/storedRecords.js";

test("SEC-002 stored collections accept empty and supported legacy records", () => {
  assert.doesNotThrow(() => validateStoredCollection("patients", []));
  assert.doesNotThrow(() => validateStoredCollection("patients", [{ id: "p-1", name: "Milo", species: "cat", extra: true }]));
  assert.doesNotThrow(() => validateStoredCollection("visits", [{ id: "v-1", patientId: "p-1" }]));
  assert.doesNotThrow(() => validateStoredCollection("visits", [{ id: "v-2" }]));
});

test("SEC-002 stored collections reject non-record, missing identity, and reader-incompatible entries", () => {
  for (const row of [null, 2, "x", [], { id: "", name: "Milo", species: "cat" }, { id: "p-1", name: 2, species: "cat" }, { id: "p-1", owner: { name: 2 } }]) {
    assert.throws(() => validateStoredCollection("patients", [row]));
  }
  assert.throws(() => validateStoredCollection("visits", [{ id: "" }]));
  assert.throws(() => validateStoredCollection("visits", [{ id: "v-1", treatmentLog: "broken" }]));
  assert.throws(() => validateStoredCollection("visits", [{ id: "v-1", costs: [null] }]));
  assert.throws(() => validateStoredCollection("visits", [{ id: "v-1", costs: [{ item: "exam", amount: "bad" }] }]));
});

test("SEC-002 validator detects a malformed row after valid records", () => {
  assert.throws(() => validateStoredCollection("patients", [{ id: "p-1", name: "Milo", species: "cat" }, null]));
});
