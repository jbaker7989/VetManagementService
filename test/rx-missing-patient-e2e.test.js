// #73 END-TO-END: real staff sign-in, HTTP, SQLite, the #49 enablement gate with a recorded Rx report, the server's
// drug catalog and the real Rx agent. Only the model session is a scripted, counting double. A veterinarian asks Rx
// for a visit whose patient has no species: 422 with the species message, no model call and no agent-to-agent row.
// Once the species is recorded, the same request reaches the Rx model. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { rxCatalog } from "../lib/agentSession.js";
import { createRxAgent, SPECIES_MISSING } from "../lib/rxAgent.js";
import { createRxEnablement, recordRxReport } from "../lib/rx/enablement.js";
import { evaluateRx, reportHash } from "../lib/eval/rx.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const MEMBERS = [{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }, { sub: "oidc|admin-1", id: "admin-1", role: "admin" }];
const staff = Object.freeze({ type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" });

test("#73 end-to-end AC2/AC3: Ask Rx for a species-less patient returns 422 with the message, then works once the species is recorded", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "SyntheticPet", owner: { name: "Synthetic Owner" } }],
    visits: [{ id: "v-0001", patientId: "p-0001", status: "in-treatment", medications: [] }] });
  const reply = JSON.parse(await readFile(new URL("../eval/rx/recordings/dog-osteoarthritis.json", import.meta.url), "utf8")).response;
  const model = { sessions: 0, prompts: 0 };
  const sessionFactory = async () => {
    model.sessions += 1;
    let listen = () => {};
    return { subscribe(fn) { listen = fn; return () => {}; }, async abort() {}, dispose() {}, async prompt() {
      model.prompts += 1;
      listen({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(reply) } });
    } };
  };
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const adminProvider = await startOidcProvider({ subject: "oidc|admin-1" });
  const env = { VET_RX_AGENT_ENABLED: "true", VET_AGENT_PROVIDER: "test", VET_AGENT_MODEL: "model" };
  const start = (issuer) => serve(createApp({ dataStore: temp.store, rxCatalog, rxEnablement: createRxEnablement({ store: temp.store, env }),
    rxAgent: createRxAgent({ store: temp.store, clinicId: "north", catalog: rxCatalog, executor: { type: "system", id: "agent", clinicId: "north", role: "service" }, sessionFactory, env: {} }),
    env: clinicEnv({ issuer, members: MEMBERS }), allowLoopbackOIDCForTests: true }));
  const vetApp = await start(provider.issuer);
  const adminApp = await start(adminProvider.issuer);
  t.after(async () => { await vetApp.close(); await adminApp.close(); await provider.close(); await adminProvider.close(); await temp.close(); });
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
  // The recorded Rx eval report is itself an agent_messages row (lib/rx/enablement.js); the refusal must add none.
  const before = (await temp.store.listAgentMessages()).length;
  const ask = () => call(vetApp.base, "/api/visits/v-0001/rx-consultations", { method: "POST", headers: vet, body: { sessionId, question: "What are the options?" } });

  const refused = await ask();
  assert.equal(refused.status, 422, refused.body);
  const body = JSON.parse(refused.body);
  assert.equal(body.error, SPECIES_MISSING);
  assert.equal(body.code, "SPECIES_MISSING");
  assert.equal(refused.headers["cache-control"], "no-store");
  assert.deepEqual(model, { sessions: 0, prompts: 0 }, "no model session or call");
  const rows = await temp.store.listAgentMessages();
  assert.equal(rows.length, before, "no agent-to-agent row");
  assert.equal(rows.filter((row) => row.kind === "request" || row.fromAgent === "ask-rx").length, 0, "no Ask Rx request was logged");
  const [recorded] = await temp.store.listAuditEvents({ action: "rx_consultation_result" });
  assert.deepEqual({ outcome: recorded.outcome, status: recorded.metadata.status }, { outcome: "failure", status: 422 });
  assert.doesNotMatch(JSON.stringify(await temp.store.listAuditEvents()), /SyntheticPet|What are the options/, "audit stays value-free");

  // The record is corrected: the same request now reaches the Rx model and is logged.
  await temp.store.mutatePatient({ id: "p-0001", species: "dog" }, { source: "test", sessionId: "fix-species", actor: staff });
  const answered = await ask();
  assert.equal(answered.status, 200, answered.body);
  assert.equal(model.prompts, 1);
  assert.ok((await temp.store.listAgentMessages()).length >= before + 2, "request and answer logged");
});
