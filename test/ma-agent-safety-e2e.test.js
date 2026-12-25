// End-to-end for MA-17a, MA-22, MA-24..MA-27, MA-30 and MA-31: real staff sign-in, HTTP, SQLite, enablement gate and the
// server's own drug catalog. Only the model session is a scripted double.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { rxCatalog } from "../lib/agentSession.js";
import { createRxAgent } from "../lib/rxAgent.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createRxEnablement, recordRxReport } from "../lib/rx/enablement.js";
import { evaluateRx, reportHash } from "../lib/eval/rx.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const golden = async (id) => JSON.parse(await readFile(new URL(`../eval/rx/recordings/${id}.json`, import.meta.url), "utf8")).response;
const MEMBERS = [{ sub: "oidc|vet-1", id: "vet-1", role: "veterinarian" }, { sub: "oidc|admin-1", id: "admin-1", role: "admin" }];

async function clinic(t, { patient = {}, answer, events = [], budget, behaviorDigest, readTools = false, hang = false } = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", breed: "mixed", weightKg: 20, owner: { name: "Sam Lee", phone: "555-0100" }, ...patient }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", costs: [{ item: "Exam", amount: 50, type: "vet-fee" }], totalCost: 55 }] });
  const seen = [];
  const reply = answer ?? await golden("dog-osteoarthritis");
  const sessionFactory = async ({ customTools }) => {
    let listen = () => {};
    return { subscribe(fn) { listen = fn; return () => {}; }, async abort() {}, dispose() {}, async prompt(prompt) {
      seen.push(prompt);
      if (hang) return new Promise(() => {});
      if (readTools) for (const name of ["find_patient", "list_visits"]) seen.push((await customTools.find((tool) => tool.name === name).execute(`call-${name}`, {})).content[0].text);
      events.forEach(listen);
      listen({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(reply) } });
    } };
  };
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const adminProvider = await startOidcProvider({ subject: "oidc|admin-1" });
  const start = async (issuer, gate) => serve(createApp({ dataStore: temp.store, rxCatalog, approvals: createApprovalGate({ store: temp.store }), rxEnablement: gate,
    rxAgent: createRxAgent({ store: temp.store, clinicId: "north", catalog: rxCatalog, executor: { type: "system", id: "agent", clinicId: "north", role: "service" }, sessionFactory, env: {}, ...(budget ? { budget } : {}), ...(hang ? { timeoutMs: 20 } : {}) }),
    env: { ...clinicEnv({ issuer, members: MEMBERS }) }, allowLoopbackOIDCForTests: true }));
  const env = { VET_RX_AGENT_ENABLED: "true", VET_AGENT_PROVIDER: "test", VET_AGENT_MODEL: "model" };
  const vetApp = await start(provider.issuer, createRxEnablement({ store: temp.store, env, ...(behaviorDigest ? { behaviorDigest } : {}) }));
  const adminApp = await start(adminProvider.issuer, createRxEnablement({ store: temp.store, env }));
  t.after(async () => { await vetApp.close(); await adminApp.close(); await provider.close(); await adminProvider.close(); await temp.close(); });
  const json = { "Content-Type": "application/json" };
  const vet = { ...await signIn(vetApp.base, provider), ...json };
  const admin = { ...await signIn(adminApp.base, adminProvider), ...json };
  const report = await evaluateRx({ replay: true });
  Object.assign(report, { mode: "live", model: { provider: "test", id: "model" } });
  report.sha256 = reportHash(report);
  const service = { type: "system", id: "rx-eval", clinicId: "north", role: null };
  await recordRxReport({ store: temp.store, report, actor: service });
  const enabled = await call(adminApp.base, "/api/admin/rx-recommendation", { method: "PUT", headers: admin, body: { enabled: true } });
  assert.equal(enabled.status, 200, enabled.body);
  const { sessionId } = JSON.parse((await call(vetApp.base, "/api/session", { method: "POST", headers: vet, body: {} })).body);
  return { store: temp.store, seen, sessionId,
    ask: () => call(vetApp.base, "/api/visits/v-1/rx-consultations", { method: "POST", headers: vet, body: { sessionId, question: "What are the options?" } }),
    context: () => call(vetApp.base, "/api/visits/v-1/rx-context", { headers: vet }),
    propose: (fields) => call(vetApp.base, "/api/visits/v-1/rx-proposals", { method: "POST", headers: vet, body: { sessionId, kind: "patient", fields } }),
    approveFirst: async () => {
      const [action] = JSON.parse((await call(vetApp.base, `/api/actions?sessionId=${sessionId}`, { headers: vet })).body);
      return call(vetApp.base, `/api/actions/${action.id}/approve`, { method: "POST", headers: vet, body: { sessionId } });
    },
    messages: () => call(adminApp.base, "/api/audit/agent-messages", { headers: admin }) };
}

test("MA-22/24/31 end-to-end: an enabled clinic gets a verified answer, a truthful log and a minimal disclosure", async (t) => {
  const f = await clinic(t, { readTools: true });
  const response = await f.ask();
  assert.equal(response.status, 200, response.body);
  assert.equal(JSON.parse(response.body).recommendation.options.length, 1);
  assert.doesNotMatch(f.seen.join("\n"), /Sam Lee|555-0100|totalCost|clinic agent/);
  const log = JSON.parse((await f.messages()).body);
  const consultation = (log.items ?? log.messages).filter((m) => m.conversationId === JSON.parse(response.body).conversationId);
  assert.deepEqual(consultation.map((m) => m.fromAgent), ["ask-rx", "rx-recommendation", "rx-recommendation"]);
  assert.equal(log.chain.ok, true);
});
test("MA-25 end-to-end: a clinic enabled on older behaviour gets 409 and no model call", async (t) => {
  const f = await clinic(t, { behaviorDigest: async () => "f".repeat(64) });
  assert.equal((await f.ask()).status, 409);
  assert.equal(f.seen.length, 0);
});
test("MA-26 end-to-end: the vet sees the MDR1 alert although the model gave no caution", async (t) => {
  const answer = await golden("collie-ivermectin");
  answer.options.forEach((option) => { option.cautions = []; });
  const f = await clinic(t, { answer, patient: { breed: "Collie" } });
  assert.deepEqual(JSON.parse((await f.ask()).body).recommendation.options[0].safetyAlerts.map((a) => a.code), ["mdr1-breed"]);
});
test("MA-27 end-to-end: an allergy recorded through the approval gate alerts on the next consultation", async (t) => {
  const answer = await golden("dog-osteoarthritis");
  const f = await clinic(t, { answer });
  assert.equal(JSON.parse((await f.context()).body).allergies, "");
  assert.equal((await f.propose({ allergies: "NSAIDs: vomiting blood" })).status, 202);
  assert.equal((await f.approveFirst()).status, 200);
  assert.equal(JSON.parse((await f.context()).body).allergies, "NSAIDs: vomiting blood");
  assert.ok(JSON.parse((await f.ask()).body).recommendation.options[0].safetyAlerts.some((a) => a.code === "recorded-allergy"));
});
test("MA-17a end-to-end: a consultation over budget returns 502 and no recommendation", async (t) => {
  const f = await clinic(t, { budget: { maxTokens: 10 }, events: [{ type: "message_end", message: { role: "assistant", usage: { totalTokens: 11 } } }] });
  const response = await f.ask();
  assert.equal(response.status, 502);
  assert.equal(JSON.parse(response.body).recommendation, undefined);
});
test("#84 end-to-end: a consultation that times out returns 502 and shows nothing", async (t) => {
  const f = await clinic(t, { hang: true });
  const response = await f.ask();
  assert.equal(response.status, 502);
  assert.equal(JSON.parse(response.body).answer, undefined);
});
