// #88 END-TO-END: the bulk upload through its HTTP entry points (real createApp from server.js, the real store):
// POST /api/upload streams a preview with a before/after diff per row and high-risk flags; POST /api/upload/confirm
// takes the ticked rows (checkedRows), refuses deceased-status changes, skips unticked high-risk rows, re-plans every
// row so a patient created in between is updated rather than duplicated, and rejects duplicate rows in one file.
// Field values reach only the staff stream, never audit metadata or the log. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { CHANGED_SINCE_PREVIEW, DECEASED_REFUSAL } from "../lib/intake.js";
import { startTestApp } from "./helpers/app.js";

const ndjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
const biscuit = Object.freeze({
  id: "p-0001", name: "Biscuit", species: "dog", breed: "mixed/unknown", sex: "male", neutered: true, weightKg: 20,
  isActive: true, deathDate: null, owner: { name: "Sam Synthetic", phone: "555-0100", email: "sam@example.test", address: "1 Test Lane" },
});

async function upload(app, content) {
  const response = await app.fetch("/api/upload", post({ sessionId: app.sessionId, filename: "patients.csv", content }));
  assert.equal(response.status, 200);
  return ndjson(await response.text()).find((e) => e.type === "preview");
}

async function confirm(app, pendingId, extra = {}) {
  const response = await app.fetch("/api/upload/confirm", post({ sessionId: app.sessionId, pendingId, ...extra }));
  assert.equal(response.status, 200);
  return ndjson(await response.text()).find((e) => e.type === "summary");
}

async function withApp(t, patients = [biscuit]) {
  const app = await startTestApp({ patients: structuredClone(patients) });
  t.after(() => app.close());
  return app;
}

test("#88 e2e AC1/AC2: the deceased flag previews as high-risk, the row is refused and the patient stays active", async (t) => {
  const app = await withApp(t);
  const preview = await upload(app, "id,isActive\np-0001,false\n");
  assert.equal(preview.pendingId, null, "nothing is left to confirm");
  assert.equal(preview.rejected.length, 1);
  assert.deepEqual(preview.rejected[0].errors, [DECEASED_REFUSAL]);
  const flag = preview.rejected[0].changes.find((c) => c.field === "isActive");
  assert.deepEqual([flag.before, flag.after, flag.highRisk], [true, false, true]);
  const stored = await app.store.findPatient({ id: "p-0001" });
  assert.equal(stored.isActive, true);
  assert.equal(stored.deathDate, null);
});

test("#88 e2e AC2: a weight change without the tick is skipped; with the tick it saves; values stay out of audit and logs", async (t) => {
  const app = await withApp(t);
  const logged = [];
  t.mock.method(console, "log", (...args) => { logged.push(args.join(" ")); });
  const first = await upload(app, "id,weightKg,owner.phone\np-0001,25,555-0199\n");
  const [row] = first.patients;
  assert.deepEqual([row.row, row.action, row.highRisk], [1, "updated", true]);
  assert.deepEqual(row.changes.filter((c) => c.highRisk).map((c) => [c.field, c.before, c.after]), [["weightKg", 20, 25], ["owner.phone", "555-0100", "555-0199"]]);

  const unticked = await confirm(app, first.pendingId);
  assert.deepEqual(unticked.skipped, [{ row: 1, name: "Biscuit", fields: ["weightKg", "owner.phone"] }]);
  assert.equal(unticked.updated, 0);
  assert.equal((await app.store.findPatient({ id: "p-0001" })).weightKg, 20);

  const second = await upload(app, "id,weightKg,owner.phone\np-0001,25,555-0199\n");
  const ticked = await confirm(app, second.pendingId, { checkedRows: [1] });
  assert.equal(ticked.updated, 1);
  assert.deepEqual(ticked.skipped, []);
  const saved = await app.store.findPatient({ id: "p-0001" });
  assert.deepEqual([saved.weightKg, saved.owner.phone], [25, "555-0199"]);

  const evidence = JSON.stringify(await app.store.listAuditEvents({ limit: 1000 })) + logged.join("\n");
  assert.doesNotMatch(evidence, /555-0199|555-0100/, "no field value in audit events or the log");
  assert.match(evidence, /weightKg/, "field names are recorded");
});

test("#88 e2e AC3: a patient created between preview and confirm is updated, never duplicated", async (t) => {
  const app = await withApp(t, []);
  const preview = await upload(app, "name,species,owner.name\nRex,dog,Ann Synthetic\n");
  assert.equal(preview.patients[0].action, "created");
  await app.store.upsertPatient({ name: "Rex", species: "dog", owner: { name: "Ann Synthetic" } }, { source: "test" });
  const summary = await confirm(app, preview.pendingId);
  assert.deepEqual([summary.created, summary.updated], [0, 1]);
  assert.equal((await app.store.listPatients()).filter((p) => p.name === "Rex").length, 1);
});

test("#88 e2e AC3: a row whose patient changed since preview is rejected and nothing is saved for it", async (t) => {
  const app = await withApp(t);
  const preview = await upload(app, "id,breed\np-0001,collie\n");
  await app.store.upsertPatient({ id: "p-0001", breed: "beagle" }, { source: "test" });
  const summary = await confirm(app, preview.pendingId);
  assert.deepEqual(summary.rejected, [{ row: 1, errors: [CHANGED_SINCE_PREVIEW] }]);
  assert.equal((await app.store.findPatient({ id: "p-0001" })).breed, "beagle");
});

test("#88 e2e AC3: duplicate rows for one patient in a file are both rejected, naming the rows", async (t) => {
  const app = await withApp(t, []);
  const preview = await upload(app, "name,species,owner.name\nRex,dog,Ann Synthetic\nPip,cat,Ann Synthetic\nREX,dog,Ann Synthetic\n");
  assert.deepEqual(preview.rejected.map((r) => r.row), [1, 3]);
  assert.ok(preview.rejected.every((r) => /rows 1, 3/.test(r.errors.join(" "))));
  const summary = await confirm(app, preview.pendingId);
  assert.deepEqual([summary.created, summary.updated], [1, 0]);
  assert.deepEqual((await app.store.listPatients()).map((p) => p.name), ["Pip"]);
});
