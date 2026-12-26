// #73 INTEGRATION: the real Rx agent over a real store (only the model session is a counting double), directly and
// through the real Ask Rx route. A missing patient and a patient with no species get their own codes, statuses and
// messages, with no model session and no agent_messages row. The route's own visit/patient check (404) and the
// agent's defence-in-depth not_found (a patient gone between the route's check and the agent's lookup) are both
// covered. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createRxAgent, INVALID_SPECIES, RX_PATIENT_NOT_FOUND, SPECIES_MISSING } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { createTempStore } from "./helpers/app.js";
import { call, serve, signIn, clinicEnv } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const catalog = createDrugCatalog();
const initiator = { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" };

function countingModel() {
  const model = { sessions: 0 };
  return { model, sessionFactory: async () => { model.sessions += 1; throw new Error("no model session may open for this patient"); } };
}

async function storeWith(t, patient) {
  const temp = await createTempStore({ patients: patient ? [patient] : [],
    visits: [{ id: "v-0001", patientId: "p-0001", status: "checked-in", medications: [] }] });
  t.after(() => temp.close());
  return temp.store;
}

// The stored-record schema (lib/storedRecords.js) allows a species that is absent or null, but refuses an empty or
// whitespace-only string, so those two forms reach consult only from other callers: they are covered here through a
// store wrapper over the real record (and in the unit test).
const blank = (species) => (store) => ({ ...store, findPatient: async (query) => ({ ...await store.findPatient(query), species }) });

test("#73 integration AC1/AC3: consult over a real store — missing patient and each no-species form", async (t) => {
  const dog = { id: "p-0001", name: "Synthetic Dog", owner: { name: "Synthetic Owner" } };
  const cases = [
    [null, "not_found", RX_PATIENT_NOT_FOUND],
    [dog, "species_missing", SPECIES_MISSING],
    [{ ...dog, species: null }, "species_missing", SPECIES_MISSING],
    [{ ...dog, species: "dog" }, "species_missing", SPECIES_MISSING, blank("")],
    [{ ...dog, species: "dog" }, "species_missing", SPECIES_MISSING, blank("   ")],
    [{ ...dog, species: "dragon" }, "invalid_species", INVALID_SPECIES],
  ];
  for (const [patient, code, message, wrap = (store) => store] of cases) {
    const store = wrap(await storeWith(t, patient));
    const { model, sessionFactory } = countingModel();
    const rx = createRxAgent({ store, catalog, env: {}, sessionFactory });
    const result = await rx.consult({ patientId: "p-0001", visitId: "v-0001", question: "Options?", initiator: { type: "anonymous" } });
    assert.deepEqual({ ok: result.ok, code: result.code, message: result.message }, { ok: false, code, message }, JSON.stringify(patient?.species));
    assert.equal(model.sessions, 0, "no model session");
    assert.deepEqual(await store.listAgentMessages(), [], "no agent_messages row");
    assert.equal((await store.verifyAgentMessages()).ok, true);
  }
});

async function routeFixture(t, { patient, rxStore } = {}) {
  const temp = await createTempStore({ patients: patient ? [patient] : [],
    visits: [{ id: "v-0001", patientId: "p-0001", status: "checked-in", medications: [] }] });
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const { model, sessionFactory } = countingModel();
  const rxAgent = createRxAgent({ store: rxStore?.(temp.store) ?? temp.store, clinicId: "north", catalog, env: {}, sessionFactory });
  const app = createApp({ dataStore: temp.store, rxEnablement: { status: async () => ({ enabled: true }) }, rxAgent,
    env: clinicEnv({ issuer: provider.issuer, members: [{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }] }),
    allowLoopbackOIDCForTests: true, getSession: async () => { throw new Error("Clinic model must never be called"); } });
  const running = await serve(app);
  t.after(async () => { await running.close(); await provider.close(); await temp.close(); });
  const headers = { ...await signIn(running.base, provider), "Content-Type": "application/json" };
  const { sessionId } = JSON.parse((await call(running.base, "/api/session", { method: "POST", headers, body: {} })).body);
  const ask = () => call(running.base, "/api/visits/v-0001/rx-consultations", { method: "POST", headers, body: { sessionId, question: "What options should I consider?" } });
  return { store: temp.store, model, ask };
}

const result = async (store) => (await store.listAuditEvents({ action: "rx_consultation_result" }));

test("#73 integration AC2/AC3: route maps species_missing to 422 with its message and code; no session, no A2A row", async (t) => {
  const dog = { id: "p-0001", name: "Synthetic Dog", owner: { name: "Synthetic Owner" } };
  for (const options of [{ patient: dog }, { patient: { ...dog, species: null } }, { patient: { ...dog, species: "dog" }, rxStore: blank("  ") }]) {
    const f = await routeFixture(t, options);
    const response = await f.ask();
    assert.equal(response.status, 422, response.body);
    const body = JSON.parse(response.body);
    assert.equal(body.error, SPECIES_MISSING);
    assert.equal(body.code, "SPECIES_MISSING");
    assert.ok(body.catalog, "the catalog envelope is kept");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(f.model.sessions, 0);
    assert.deepEqual(await f.store.listAgentMessages(), []);
    const [recorded] = await result(f.store);
    assert.equal(recorded.outcome, "failure");
    assert.equal(recorded.metadata.status, 422);
  }
});

test("#73 integration AC2: an unrecognised species keeps 422 with INVALID_SPECIES and its own code", async (t) => {
  const f = await routeFixture(t, { patient: { id: "p-0001", name: "Synthetic Dog", species: "dragon", owner: { name: "Synthetic Owner" } } });
  const response = await f.ask();
  assert.equal(response.status, 422);
  assert.deepEqual({ error: JSON.parse(response.body).error, code: JSON.parse(response.body).code }, { error: INVALID_SPECIES, code: "INVALID_SPECIES" });
  assert.equal(f.model.sessions, 0);
  assert.deepEqual(await f.store.listAgentMessages(), []);
});

test("#73 integration AC2/AC3: the route's own check returns 404 for a visit whose patient does not exist", async (t) => {
  const f = await routeFixture(t, { patient: null });
  const response = await f.ask();
  assert.equal(response.status, 404);
  assert.equal(JSON.parse(response.body).error, "Visit or patient not found");
  assert.equal(f.model.sessions, 0);
  assert.deepEqual(await f.store.listAgentMessages(), []);
  assert.equal((await result(f.store)).length, 0, "rejected before any consultation was started");
});

test("#73 integration AC2/AC3: consult's not_found (patient gone after the route's check) maps to 404 with its message and code", async (t) => {
  const f = await routeFixture(t, { patient: { id: "p-0001", name: "Synthetic Dog", species: "dog", owner: { name: "Synthetic Owner" } },
    rxStore: (store) => ({ ...store, findPatient: async () => null }) });
  const response = await f.ask();
  assert.equal(response.status, 404, response.body);
  const body = JSON.parse(response.body);
  assert.equal(body.error, RX_PATIENT_NOT_FOUND);
  assert.equal(body.code, "PATIENT_NOT_FOUND");
  assert.equal(f.model.sessions, 0);
  assert.deepEqual(await f.store.listAgentMessages(), []);
  const [recorded] = await result(f.store);
  assert.equal(recorded.metadata.status, 404);
});

// #73 follow-up: a deterministic refusal is not an agent failure. The durable workflow run end carries the closed
// reason species_missing, not_found or invalid_species (never agent_error), and the audit trail stays value-free.
test("#73 integration: the workflow run for a species_missing, not_found or invalid_species refusal ends with that reason, not agent_error", async (t) => {
  const dog = { id: "p-0001", name: "Synthetic Dog", owner: { name: "Synthetic Owner" } };
  for (const [options, reason, status] of [
    [{ patient: dog }, "species_missing", 422],
    [{ patient: { ...dog, species: "dog" }, rxStore: (store) => ({ ...store, findPatient: async () => null }) }, "not_found", 404],
    [{ patient: { ...dog, species: "dragon" } }, "invalid_species", 422],
  ]) {
    const f = await routeFixture(t, options);
    const response = await f.ask();
    assert.equal(response.status, status, response.body);
    const starts = await f.store.listAuditEvents({ action: "workflow.run_start" });
    const ends = await f.store.listAuditEvents({ action: "workflow.run_end" });
    assert.equal(starts.length, 1, reason);
    assert.equal(ends.length, 1, reason);
    assert.equal(ends[0].target.id, starts[0].target.id, "the refused consultation's own run");
    assert.equal(ends[0].outcome, "failure");
    assert.equal(ends[0].metadata.reason, reason);
    const all = await f.store.listAuditEvents();
    assert.equal(all.filter((event) => event.metadata?.reason === "agent_error").length, 0, `${reason}: no agent_error anywhere`);
    assert.doesNotMatch(JSON.stringify(all), /Synthetic|dragon|What options|has no species|could not be found|not recognized/, "closed codes only; no patient values or message text");
    assert.equal(f.model.sessions, 0);
  }
});
