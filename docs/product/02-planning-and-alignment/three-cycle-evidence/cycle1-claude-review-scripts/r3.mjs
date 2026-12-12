import { startTestApp } from "../../../../../test/helpers/app.js";
const app = await startTestApp({
  patients: [{ id: "p-0001", name: "Token Id Pet", species: "cat" }, { id: "legacy patient 7", name: "Space Id Pet", species: "cat" }],
  visits: [{ id: "v-0001", patientId: "legacy patient 7", reasonForVisit: "synthetic", status: "checked-in" }],
});
const show = async (label, res) => console.log(label, res.status, (await res.text()).slice(0, 160));
console.log("#23 validator accepts the unique legacy ID; store imports it:", (await app.store.listPatients()).map((p) => p.id));
await show("GET /readyz ->", await app.fetch("/readyz"));
await show("GET /api/patients ->", await app.fetch("/api/patients"));
await show("GET /api/visits ->", await app.fetch("/api/visits"));
await show("GET /api/patients/legacy%20patient%207/contact ->", await app.fetch("/api/patients/legacy%20patient%207/contact"));
await show("POST assign (legacy id) ->", await app.fetch("/api/patients/legacy%20patient%207/assign-veterinarian", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ veterinarianId: null }) }));
try { await app.store.upsertPatient({ id: "legacy patient 7", species: "dog" }, { source: "test" }); console.log("store update ok"); } catch (e) { console.log("store.upsertPatient(legacy id) ->", e.code, e.message); }
console.log("durable events:", (await app.store.listAuditEvents()).map((e) => `${e.action}:${e.outcome}`).join(", "));
await app.close();
