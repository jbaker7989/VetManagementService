// #74 INTEGRATION: the real Ask Rx route over a real store and the real Rx agent (only the model session is a
// counting double), and the store's prescription rule over SQLite always and PostgreSQL 16 when VET_PG_TEST_URL is
// set. A deceased patient gets no consultation (409, no A2A row, no model call, audited denied/patient_deceased)
// and no NEW prescription on any write path (gate, chat tool, MCP proposal, Ask Rx proposal). Recorded history,
// revert and restore are unchanged. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createApp } from "../server.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createVetTools } from "../lib/tools.js";
import { createStore } from "../lib/store.js";
import { createBackups } from "../lib/backups.js";
import { PATIENT_DECEASED } from "../lib/patientStatus.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { prescriptionStore, MEDICATION } from "./helpers/retention.js";
import { call, serve, signIn, clinicEnv, machine, sha256 } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const ctx = (sessionId) => ({ source: "test", sessionId, actor: staff });
const catalog = createDrugCatalog();
const VALID_RX_JSON = JSON.stringify({
  catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
  options: [{ cfr: "21 CFR 520.304", name: "Carprofen", route: "oral", rxOnly: true, species: ["dog"],
    labelAmountQuote: "2 mg per pound (/lb) of body weight once daily or 1 mg/lb twice daily.",
    indicationsQuote: "For the relief of pain and inflammation associated with osteoarthritis", cautions: [] }],
  questions: [], rejectedCount: 0,
});
const DEATH = "2026-12-01T00:00:00.000Z";
const proposerToken = "rxDeceasedProposer_0123456789abcdefghijkl";

async function routeFixture(t, { isActive = true, rxStore } = {}) {
  const patient = { id: "p-0001", name: "Synthetic Dog", species: "dog", owner: { name: "Synthetic Owner" },
    ...(isActive ? {} : { isActive: false, deathDate: DEATH }) };
  const temp = await createTempStore({ patients: [patient], visits: [{ id: "v-0001", patientId: patient.id, status: "checked-in", medications: [] }] });
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const model = { sessions: 0, prompts: 0 };
  const rxAgent = createRxAgent({ store: rxStore?.(temp.store) ?? temp.store, clinicId: "north", catalog, env: {}, sessionFactory: async () => {
    model.sessions += 1;
    let listener;
    return { subscribe(fn) { listener = fn; return () => {}; }, dispose() {},
      async prompt() { model.prompts += 1; listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: VALID_RX_JSON } }); } };
  } });
  const app = createApp({ dataStore: temp.store, rxEnablement: { status: async () => ({ enabled: true }) }, rxAgent,
    env: { ...clinicEnv({ issuer: provider.issuer, members: [{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }] }),
      VET_API_CLIENTS: JSON.stringify([{ id: "rx-proposer", sha256: sha256(proposerToken), permissions: ["propose"] }]) },
    allowLoopbackOIDCForTests: true,
    getSession: async () => { throw new Error("Clinic model must never be called"); },
  });
  const running = await serve(app);
  t.after(async () => { await running.close(); await provider.close(); await temp.close(); });
  const headers = { ...await signIn(running.base, provider), "Content-Type": "application/json" };
  const { sessionId } = JSON.parse((await call(running.base, "/api/session", { method: "POST", headers, body: {} })).body);
  const ask = () => call(running.base, "/api/visits/v-0001/rx-consultations", { method: "POST", headers, body: { sessionId, question: "What options should I consider?" } });
  return { ...temp, ...running, headers, sessionId, model, ask, patientId: patient.id };
}

test("#74 integration: an active patient gets 200 and reaches the Rx model", async (t) => {
  const f = await routeFixture(t);
  const response = await f.ask();
  assert.equal(response.status, 200, response.body);
  assert.equal(f.model.prompts, 1);
  assert.ok((await f.store.listAgentMessages()).length >= 2, "request and answer logged");
});

test("#74 integration: an inactive patient gets 409 before any A2A row, model call or workflow run, audited denied/patient_deceased", async (t) => {
  const f = await routeFixture(t, { isActive: false });
  const response = await f.ask();
  assert.equal(response.status, 409);
  assert.deepEqual(JSON.parse(response.body), { error: PATIENT_DECEASED, code: "PATIENT_DECEASED" });
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(f.model, { sessions: 0, prompts: 0 });
  assert.equal((await f.store.listAgentMessages()).length, 0);
  assert.equal((await f.store.listAuditEvents({ action: "workflow.run_start" })).length, 0);
  const events = await f.store.listAuditEvents({ action: "rx_consultation" });
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome, "denied");
  assert.deepEqual(events[0].target, { type: "visit", id: "v-0001" });
  assert.deepEqual(events[0].metadata, { source: "ui", reason: "patient_deceased", status: 409 });
  assert.doesNotMatch(JSON.stringify(events), /Synthetic|What options|2026-12-01/, "value-free");
});

test("#74 integration: a patient revived after death (isActive true again) gets 200", async (t) => {
  const f = await routeFixture(t, { isActive: false });
  assert.equal((await f.ask()).status, 409);
  const { record } = await f.store.mutatePatient({ id: f.patientId, isActive: true }, ctx("revive"));
  assert.equal(record.deathDate, null);
  const response = await f.ask();
  assert.equal(response.status, 200, response.body);
  assert.equal(f.model.prompts, 1);
});

test("#74 integration: defence in depth — a death recorded between the route's check and the Rx agent's lookup still refuses with 409", async (t) => {
  // The route sees the live record; the Rx agent's own lookup sees the patient deceased.
  const f = await routeFixture(t, { rxStore: (store) => ({ ...store,
    findPatient: async (query) => ({ ...await store.findPatient(query), isActive: false, deathDate: DEATH }) }) });
  const response = await f.ask();
  assert.equal(response.status, 409);
  assert.equal(JSON.parse(response.body).error, PATIENT_DECEASED);
  assert.deepEqual(f.model, { sessions: 0, prompts: 0 });
  assert.equal((await f.store.listAgentMessages()).length, 0);
});

test("#74 integration: the staff patient list carries isActive and still no contact details", async (t) => {
  const f = await routeFixture(t, { isActive: false });
  const list = JSON.parse((await call(f.base, "/api/patients", { headers: f.headers })).body);
  assert.deepEqual(list, [{ id: "p-0001", name: "Synthetic Dog", species: "dog", ownerFirstName: "Synthetic", flagged: false, isActive: false }]);
});

test("#74 integration: an Ask Rx prescription proposal and an MCP proposal for a deceased patient are refused before queueing", async (t) => {
  const f = await routeFixture(t, { isActive: false });
  const rx = await call(f.base, "/api/visits/v-0001/rx-proposals", { method: "POST", headers: f.headers, body: { sessionId: f.sessionId, kind: "medication",
    medication: { name: "Carprofen", fdaReference: "21 CFR 520.304", route: "oral", dosage: "44 mg", frequency: "Once daily", quantity: "10 tablets", instructions: "Give with food" } } });
  // rx-proposals is gated by the clinic's Rx record middleware; either way nothing is queued and the text is the rule's.
  assert.equal(rx.status, 400, rx.body);
  assert.equal(JSON.parse(rx.body).error, PATIENT_DECEASED);
  const mcpHeaders = { ...machine(proposerToken), "Content-Type": "application/json" };
  const mcp = await call(f.base, "/api/integrations/proposals", { method: "POST", headers: mcpHeaders,
    body: { tool: "upsert_visit", params: { id: "v-0001", medications: [MEDICATION] } } });
  assert.equal(mcp.status, 400, mcp.body);
  assert.equal(JSON.parse(mcp.body).error, PATIENT_DECEASED);
  assert.equal((await f.store.listVisits())[0].medications.length, 0);
  assert.equal((await f.store.listAuditEvents({ action: "workflow.proposal" })).length, 0);
});

// --- Store rule over both adapters ---

function withRecovery(store, dir) {
  store.recovery = createBackups({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json"), dir: path.join(dir, "backups"), store });
  return store;
}
async function sqliteStore(t) {
  const temp = await prescriptionStore({ visits: [] });
  t.after(() => temp.close());
  return withRecovery(temp.store, path.dirname(temp.patientsPath));
}
async function postgresStore(t) {
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const { createVeterinarianRoster } = await import("../lib/veterinarians.js");
  const { writeFile } = await import("node:fs/promises");
  const fixture = await postgresFactory(t);
  const rosterPath = path.join(fixture.directory, "veterinarians.json");
  await writeFile(rosterPath, JSON.stringify([{ id: "v1", name: "Dr. Synthetic Vet", staffId: "vet" }]));
  return withRecovery(createStore({
    patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"),
    authority: fixture.authority, veterinarians: createVeterinarianRoster({ path: rosterPath }), clinicLocation: TEST_CLINIC_LOCATION,
  }), fixture.directory);
}

async function seed(store) {
  const { record: patient } = await store.mutatePatient({ name: "SyntheticPet", species: "dog", owner: { name: "Synthetic Owner" } }, ctx("p"));
  const { record: visit } = await store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("v"));
  await store.mutateVisit({ id: visit.id, medications: [MEDICATION] }, ctx("rx-alive"));
  return { patient, visit };
}
const medsOf = async (store, id) => (await store.listVisits()).find((v) => v.id === id).medications;

function scenarios(label, makeStore) {
  test(`#74 integration (${label}): no new prescription for a deceased patient; history and other visit changes are unchanged; revival restores prescribing`, async (t) => {
    const store = await makeStore(t);
    const { patient, visit } = await seed(store);
    await store.mutatePatient({ id: patient.id, isActive: false }, ctx("died"));
    assert.equal(await store.prescriptionProblem({ id: visit.id, medications: [MEDICATION] }), PATIENT_DECEASED);
    assert.equal(await store.prescriptionProblem({ patientId: patient.id, medications: [MEDICATION] }), PATIENT_DECEASED, "a new visit with a prescription");
    await assert.rejects(store.mutateVisit({ id: visit.id, medications: [MEDICATION] }, ctx("rx-dead")),
      (error) => error.code === "PRESCRIPTION_RECORD_INCOMPLETE" && error.message === PATIENT_DECEASED);
    await assert.rejects(store.mutateVisit({ patientId: patient.id, status: "checked-in", medications: [MEDICATION] }, ctx("rx-new-visit")),
      { message: PATIENT_DECEASED });
    assert.equal((await medsOf(store, visit.id)).length, 1, "the prescription recorded while alive is kept");
    assert.equal((await store.listVisits()).length, 1, "no visit was created");
    // A non-prescription change to the deceased patient's visit still saves (closing it, notes).
    await store.mutateVisit({ id: visit.id, status: "discharged", treatmentLog: [{ note: "Synthetic note" }] }, ctx("close"));
    assert.equal(await store.prescriptionProblem({ id: visit.id, status: "discharged" }), null);
    await store.mutatePatient({ id: patient.id, isActive: true }, ctx("revive"));
    assert.equal(await store.prescriptionProblem({ id: visit.id, medications: [MEDICATION] }), null);
    await store.mutateVisit({ id: visit.id, medications: [MEDICATION] }, ctx("rx-revived"));
    assert.equal((await medsOf(store, visit.id)).length, 2);
  });

  test(`#74 integration (${label}): revert and snapshot restore of existing prescription history are not blocked by the rule`, async (t) => {
    const store = await makeStore(t);
    const { patient, visit } = await seed(store);
    await store.mutateVisit({ id: visit.id, status: "in-treatment" }, ctx("status"));
    const statusChange = (await store.listChanges()).find((c) => c.type === "visit" && c.recordId === visit.id && c.before?.status === "checked-in" && c.after?.status === "in-treatment");
    assert.ok(statusChange, "the status change is recorded");
    await store.mutatePatient({ id: patient.id, isActive: false }, ctx("died"));
    const snapshot = await store.snapshot("scheduled");
    assert.ok(snapshot);
    await store.recovery.revertChange(statusChange.id, { actor: staff });
    const reverted = (await store.listVisits()).find((v) => v.id === visit.id);
    assert.equal(reverted.status, "checked-in");
    assert.equal(reverted.medications.length, 1, "the recorded prescription is kept through the revert");
    await store.mutateVisit({ id: visit.id, status: "discharged" }, ctx("discharge"));
    await store.recovery.restoreSnapshot(snapshot, { actor: staff });
    const restored = (await store.listVisits()).find((v) => v.id === visit.id);
    assert.equal(restored.status, "in-treatment", "the snapshot's state, taken after the death");
    assert.equal(restored.medications.length, 1, "the restored history still has its prescription");
    assert.equal((await store.listPatients()).find((p) => p.id === patient.id).isActive, false);
  });

  test(`#74 integration (${label}): the approval gate and the chat tool refuse a new prescription for a deceased patient`, async (t) => {
    const store = await makeStore(t);
    const { patient, visit } = await seed(store);
    await store.mutatePatient({ id: patient.id, isActive: false }, ctx("died"));
    const gate = createApprovalGate({ store });
    t.after(() => gate.cancelAll());
    // Chat: the clinic agent's upsert_visit tool preflights the rule and never queues a proposal.
    let proposed = 0;
    const tools = createVetTools(store, async () => { proposed += 1; return { approved: false }; }, "chat", { localEntry: true });
    const { prescribedBy: _localPrescriber, ...modelMedication } = MEDICATION;
    const reply = await tools.find((tool) => tool.name === "upsert_visit").execute("call-1", { id: visit.id, medications: [modelMedication] });
    assert.equal(reply.content[0].text, PATIENT_DECEASED);
    assert.equal(proposed, 0);
    // Gate: a proposal queued before the death (or by any caller skipping the preflight) is refused at save.
    const done = gate.propose("s-gate", "upsert_visit", { id: visit.id, medications: [MEDICATION] }, "chat", staff);
    while (!(await gate.list("s-gate")).length) await new Promise(setImmediate);
    const [pending] = await gate.list("s-gate");
    await gate.approve("s-gate", pending.id, staff).catch(() => {});
    const outcome = await done;
    assert.notEqual(outcome.approved, true);
    assert.equal((await medsOf(store, visit.id)).length, 1, "nothing new was saved");
  });
}

scenarios("sqlite", sqliteStore);
if (process.env.VET_PG_TEST_URL) scenarios("postgres", postgresStore);
else test("#74 integration (postgres): skipped without VET_PG_TEST_URL", { skip: "set VET_PG_TEST_URL" }, () => {});
