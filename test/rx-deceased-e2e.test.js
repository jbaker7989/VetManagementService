// #74 END-TO-END: real staff sign-in, HTTP, SQLite, the #49 enablement gate with a recorded Rx report, the server's
// drug catalog, the real Rx agent and the approval queue. Only the model session is a scripted, counting double.
// A veterinarian asks Rx for a live patient; the patient is recorded deceased; Ask Rx is refused with 409 and no
// agent-to-agent traffic, a queued prescription cannot be approved, and after the record is corrected (revived)
// Ask Rx works again. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { rxCatalog } from "../lib/agentSession.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createRxEnablement, recordRxReport } from "../lib/rx/enablement.js";
import { evaluateRx, reportHash } from "../lib/eval/rx.js";
import { PATIENT_DECEASED } from "../lib/patientStatus.js";
import { prescriptionStore } from "./helpers/retention.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const MEMBERS = [{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }, { sub: "oidc|admin-1", id: "admin-1", role: "admin" }];
const staff = Object.freeze({ type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" });
const MEDICATION = { name: "Carprofen", fdaReference: "21 CFR 520.304", route: "oral", dosage: "44 mg", frequency: "Once daily", quantity: "10 tablets", instructions: "Give with food" };

async function clinic(t) {
  const temp = await prescriptionStore({ visits: [{ id: "v-0001", patientId: "p-0001", status: "in-treatment", assignedVeterinarian: "Dr. Synthetic Vet", medications: [] }] });
  const roster = [{ id: "v1", name: "Dr. Synthetic Vet", staffId: "vet-1" }];
  const veterinarians = { list: async () => roster, listSync: () => roster };
  const reply = JSON.parse(await readFile(new URL("../eval/rx/recordings/dog-osteoarthritis.json", import.meta.url), "utf8")).response;
  const model = { prompts: 0 };
  const sessionFactory = async () => {
    let listen = () => {};
    return { subscribe(fn) { listen = fn; return () => {}; }, async abort() {}, dispose() {}, async prompt() {
      model.prompts += 1;
      listen({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(reply) } });
    } };
  };
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const adminProvider = await startOidcProvider({ subject: "oidc|admin-1" });
  const approvals = createApprovalGate({ store: temp.store });
  const env = { VET_RX_AGENT_ENABLED: "true", VET_AGENT_PROVIDER: "test", VET_AGENT_MODEL: "model" };
  const start = (issuer) => serve(createApp({ dataStore: temp.store, rxCatalog, approvals, veterinarians, rxEnablement: createRxEnablement({ store: temp.store, env }),
    rxAgent: createRxAgent({ store: temp.store, clinicId: "north", catalog: rxCatalog, executor: { type: "system", id: "agent", clinicId: "north", role: "service" }, sessionFactory, env: {} }),
    env: clinicEnv({ issuer, members: MEMBERS }), allowLoopbackOIDCForTests: true }));
  const vetApp = await start(provider.issuer);
  const adminApp = await start(adminProvider.issuer);
  t.after(async () => { await approvals.cancelAll(); await vetApp.close(); await adminApp.close(); await provider.close(); await adminProvider.close(); await temp.close(); });
  const json = { "Content-Type": "application/json" };
  const vet = { ...await signIn(vetApp.base, provider), ...json };
  const admin = { ...await signIn(adminApp.base, adminProvider), ...json };
  const report = await evaluateRx({ replay: true });
  Object.assign(report, { mode: "live", model: { provider: "test", id: "model" } });
  report.sha256 = reportHash(report);
  await recordRxReport({ store: temp.store, report, actor: { type: "system", id: "rx-eval", clinicId: "north", role: null } });
  const enabled = await call(adminApp.base, "/api/admin/rx-recommendation", { method: "PUT", headers: admin, body: { enabled: true } });
  assert.equal(enabled.status, 200, enabled.body);
  const { sessionId } = JSON.parse((await call(vetApp.base, "/api/session", { method: "POST", headers: vet, body: {} })).body);
  return { store: temp.store, model, sessionId,
    ask: () => call(vetApp.base, "/api/visits/v-0001/rx-consultations", { method: "POST", headers: vet, body: { sessionId, question: "What are the options?" } }),
    patients: async () => JSON.parse((await call(vetApp.base, "/api/patients", { headers: vet })).body),
    prescribe: () => call(vetApp.base, "/api/visits/v-0001/rx-proposals", { method: "POST", headers: vet, body: { sessionId, kind: "medication", medication: MEDICATION } }),
    actions: async () => JSON.parse((await call(vetApp.base, `/api/actions?sessionId=${sessionId}`, { headers: vet })).body),
    approve: (id) => call(vetApp.base, `/api/actions/${id}/approve`, { method: "POST", headers: vet, body: { sessionId } }),
    messages: async () => (await temp.store.listAgentMessages()).length,
    meds: async () => (await temp.store.listVisits())[0].medications.length };
}

test("#74 end-to-end: Ask Rx works, is refused once the patient is recorded deceased, and works again after revival", async (t) => {
  const c = await clinic(t);
  const live = await c.ask();
  assert.equal(live.status, 200, live.body);
  assert.equal(c.model.prompts, 1);
  const logged = await c.messages();
  assert.ok(logged >= 2);
  assert.equal((await c.patients())[0].isActive, true);

  // A prescription is queued from Ask Rx while the patient is alive, then the patient is recorded deceased.
  const queued = await c.prescribe();
  assert.equal(queued.status, 202, queued.body);
  await c.store.mutatePatient({ id: "p-0001", isActive: false }, { source: "test", sessionId: "death", actor: staff });
  assert.equal((await c.patients())[0].isActive, false, "the staff list tells the UI to hide Ask Rx");

  const refused = await c.ask();
  assert.equal(refused.status, 409);
  assert.deepEqual(JSON.parse(refused.body), { error: PATIENT_DECEASED, code: "PATIENT_DECEASED" });
  assert.equal(c.model.prompts, 1, "no model call");
  assert.equal(await c.messages(), logged, "no agent-to-agent row");
  const denied = (await c.store.listAuditEvents({ action: "rx_consultation" })).filter((e) => e.outcome === "denied");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].metadata.reason, "patient_deceased");

  // The prescription queued while alive cannot be approved now, and a new one is refused before queueing.
  const [pending] = await c.actions();
  assert.ok(pending, "the queued prescription is listed");
  const approved = await c.approve(pending.id);
  assert.notEqual(approved.status, 200, approved.body);
  assert.match(approved.body, /recorded as deceased/);
  assert.equal(await c.meds(), 0, "no prescription was saved for a deceased patient");
  const fresh = await c.prescribe();
  assert.equal(fresh.status, 400);
  assert.equal(JSON.parse(fresh.body).error, PATIENT_DECEASED);

  // The death was recorded in error: revival restores Ask Rx.
  await c.store.mutatePatient({ id: "p-0001", isActive: true }, { source: "test", sessionId: "revive", actor: staff });
  const revived = await c.ask();
  assert.equal(revived.status, 200, revived.body);
  assert.equal(c.model.prompts, 2);
});
