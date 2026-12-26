// #89 validation finding V89-1: the name rule ignores case but not surrounding or repeated whitespace, so a stored
// "Max " and a stored "max" were not both found for "Max": find_patient returned one of two same-named patients as if
// it were the only match, and a padded query found none. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore, patientMatches } from "../lib/store.js";
import { findPatientForModel } from "../lib/modelViews.js";
import { planIntake } from "../lib/intake.js";

test("#89 V89-1 unit: the name rule ignores case, surrounding and repeated whitespace in stored and queried names", () => {
  const max = { name: " Max ", owner: { name: "Ann  Synthetic " } };
  assert.ok(patientMatches(max, { name: "max" }));
  assert.ok(patientMatches(max, { name: "  MAX" }));
  assert.ok(patientMatches(max, { name: "Max", ownerName: "ann synthetic" }));
  assert.ok(!patientMatches(max, { name: "Maxi" }));
  assert.ok(!patientMatches(max, { name: "Max", ownerName: "Ann Example" }));
  assert.ok(!patientMatches(max, { name: "   " }), "a blank name matches nothing");
});

test("#89 V89-1 integration: on a real SQLite store, whitespace variants of one name are ambiguous, not an arbitrary pick", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-89-ws-"));
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  const padded = await store.upsertPatient({ name: "Max ", species: "dog", owner: { name: " Ann  Synthetic", phone: "555-0100" } });
  const plain = await store.upsertPatient({ name: "max", species: "cat", owner: { name: "Ann Synthetic" } });
  assert.equal(padded.name, "Max ", "the stored name keeps its padding (records are not rewritten)");

  for (const query of [{ name: "Max" }, { name: " max " }, { name: "Max", ownerName: "ann synthetic" }]) {
    const view = await findPatientForModel(store, query);
    assert.equal(view?.ambiguous, true, `${JSON.stringify(query)} is ambiguous`);
    assert.deepEqual(view.candidates.map((c) => c.id).sort(), [padded.id, plain.id].sort());
    assert.doesNotMatch(JSON.stringify(view), /Synthetic|555-0100/);
  }
  await assert.rejects(store.findVersion("patients", { name: "MAX", ownerName: "Ann Synthetic" }), { code: "PATIENT_AMBIGUOUS" });

  const plan = await planIntake(store, [{ name: "Max", species: "dog", "owner.name": "Ann Synthetic" }]);
  assert.deepEqual(plan.rejected, [{ row: 1, errors: ["matches 2 existing patients; add id"] }]);
});

test("#89 V89-1 e2e: over HTTP, an upload row for Max is refused when the stored Max patients differ only in case and spacing", async (t) => {
  const { startTestApp } = await import("./helpers/app.js");
  const contact = { phone: "555-0100", email: "owner@example.test", address: "1 Test Lane" };
  const app = await startTestApp({ patients: [
    { id: "p-0001", name: "Max ", species: "dog", breed: "Beagle", owner: { name: "Ann  Synthetic", ...contact } },
    { id: "p-0002", name: "max", species: "cat", breed: "Tabby", owner: { name: " Ann Synthetic", ...contact } },
  ] });
  t.after(() => app.close());
  const before = await app.store.listPatients();
  const response = await app.fetch("/api/upload", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
    body: JSON.stringify({ sessionId: app.sessionId, filename: "patients.csv", content: "name,species,owner.name,breed\nMax,dog,Ann Synthetic,Basset\n" }) });
  assert.equal(response.status, 200);
  const preview = (await response.text()).trim().split("\n").map((line) => JSON.parse(line)).find((e) => e.type === "preview");
  assert.deepEqual(preview.rejected, [{ row: 1, errors: ["matches 2 existing patients; add id"] }]);
  assert.equal(preview.pendingId, null, "nothing is left to confirm");
  assert.deepEqual(await app.store.listPatients(), before, "nothing saved");
});
