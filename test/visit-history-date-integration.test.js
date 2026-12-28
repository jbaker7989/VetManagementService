import test from "node:test";
import assert from "node:assert/strict";
import * as history from "../public/history.js";
import { startTestApp } from "./helpers/app.js";

test("#93 AC1/AC2 integration: the patient and visit lists supply the join and all three timestamps", async (t) => {
  const patient = { id: "p-0093", name: "Synthetic Cat", species: "cat" };
  const visit = {
    id: "v-0012",
    patientId: patient.id,
    scheduledAt: "2026-04-14T13:00:00.000Z",
    checkedInAt: "2026-04-12T00:30:00.000Z",
    createdAt: "2026-04-08T13:00:00.000Z",
  };
  const app = await startTestApp({ patients: [patient], visits: [visit] });
  t.after(() => app.close());

  const [patientsResponse, visitsResponse] = await Promise.all([
    app.fetch("/api/patients"),
    app.fetch("/api/visits"),
  ]);
  assert.equal(patientsResponse.status, 200);
  assert.equal(visitsResponse.status, 200);

  const [listedPatient] = await patientsResponse.json();
  assert.equal(listedPatient.id, patient.id);
  const listedVisit = (await visitsResponse.json()).find((row) => row.patientId === listedPatient.id);
  assert.ok(listedVisit, "visit joins to the listed patient");
  assert.equal(listedVisit.id, visit.id);
  assert.equal(listedVisit.scheduledAt, visit.scheduledAt);
  assert.equal(listedVisit.checkedInAt, visit.checkedInAt);
  assert.equal(listedVisit.createdAt, visit.createdAt);
  assert.equal(history.visitHistoryDateLabel(listedVisit), new Date(visit.scheduledAt).toLocaleDateString());
});
