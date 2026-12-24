import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { createRxAgent, LOG_UNAVAILABLE, RX_FAILED, RX_UNVERIFIABLE } from "../lib/rxAgent.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";

// A valid structured answer (#46) quoting the real bundled carprofen section exactly.
const VALID_RX_JSON = JSON.stringify({
  catalogAsOf: createDrugCatalog().asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
  options: [{ cfr: "21 CFR 520.304", name: "Carprofen", route: "oral", rxOnly: true, species: ["dog"],
    labelAmountQuote: "2 mg per pound (/lb) of body weight once daily or 1 mg/lb twice daily.",
    indicationsQuote: "For the relief of pain and inflammation associated with osteoarthritis", cautions: [] }],
  questions: [], rejectedCount: 0,
});
import { createVetTools, sessionToolNames } from "../lib/tools.js";
import { scoreCase } from "../lib/eval/scorer.js";
import { caseSchema } from "../lib/eval/format.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { call, serve, signIn, clinicEnv, machine, sha256 } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const patient = { id: "p-0001", name: "Example Dog", species: "dog", owner: { name: "Example Owner" } };
const visit = { id: "v-0001", patientId: patient.id, intakeType: "walk-in", status: "checked-in", medications: [] };
const token = "rxSyntheticMachine_0123456789abcdefghijkl";

async function fixture(t, { role = "veterinarian", rxAgent, env = {}, workflow, realRx = false } = {}) {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const provider = await startOidcProvider({ subject: "oidc|vet-1" });
  const requests = [];
  const fake = { consult: async (request) => { requests.push(request); return { ok: true, conversationId: randomUUID(), answer: "Reference information" }; } };
  if (realRx) rxAgent = createRxAgent({ store: temp.store, clinicId: "north", catalog: createDrugCatalog(), sessionFactory: async () => {
    let listener;
    return { subscribe(fn) { listener = fn; return () => {}; },
      async prompt() { listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: VALID_RX_JSON } }); }, dispose() {} };
  } });
  const app = createApp({ dataStore: temp.store, rxEnablement: { status: async () => ({ enabled: true }) }, rxAgent: rxAgent === undefined ? fake : rxAgent, workflow,
    env: { ...clinicEnv({ issuer: provider.issuer, members: [{ sub: "oidc|vet-1", id: "vet-1", role }] }),
      VET_API_CLIENTS: JSON.stringify([{ id: "rx-machine", sha256: sha256(token), permissions: ["chat"] }]), ...env },
    allowLoopbackOIDCForTests: true,
    getSession: async () => { throw new Error("Clinic model must never be called"); },
  });
  const running = await serve(app);
  t.after(async () => { await running.close(); await provider.close(); await temp.close(); });
  const headers = { ...await signIn(running.base, provider), "Content-Type": "application/json" };
  async function session(h = headers) { return JSON.parse((await call(running.base, "/api/session", { method: "POST", headers: h, body: {} })).body).sessionId; }
  const sessionId = await session();
  const post = (body = {}, id = visit.id, h = headers) => call(running.base, `/api/visits/${id}/rx-consultations`, {
    method: "POST", headers: h, body: { sessionId, question: "What options should I consider?", ...body },
  });
  return { ...temp, ...running, headers, requests, post, session };
}

test("MA-02 integration: trusted visit lookup and workflow, with legacy and structured results", async (t) => {
  const f = await fixture(t);
  const response = await f.post({ patientId: "p-spoof", initiator: { id: "spoof" }, run: { id: "spoof" } });
  assert.equal(response.status, 200);
  assertCatalogEnvelope(JSON.parse(response.body), { conversationId: JSON.parse(response.body).conversationId, recommendation: null, answer: "Reference information" });
  const [request] = f.requests;
  assert.equal(request.patientId, patient.id);
  assert.equal(request.visitId, visit.id);
  assert.equal(request.initiator.id, "vet-1");
  const starts = await f.store.listAuditEvents({ action: "workflow.run_start" });
  assert.equal(starts.length, 1);
  assert.equal(starts[0].metadata.source, "ui");
  assert.equal((await f.store.listAuditEvents({ action: "workflow.run_end" }))[0].outcome, "success");
  const events = await f.store.listAuditEvents({ action: "rx_consultation" });
  assert.equal(events[0].target.id, visit.id);
  assert.doesNotMatch(JSON.stringify(events), /What options/);
  const recommendation = { options: [], questions: [] };
  const structured = await fixture(t, { rxAgent: { consult: async () => ({ ok: true, conversationId: "structured", answer: "No options", recommendation }) } });
  assertCatalogEnvelope(JSON.parse((await structured.post()).body), { conversationId: "structured", recommendation, answer: "No options" });
});

test("MA-02 integration: non-vets are audited and send no A2A messages", async (t) => {
  for (const role of ["staff", "admin"]) {
    const f = await fixture(t, { role });
    assert.equal((await f.post({ initiator: { role: "veterinarian" } })).status, 403);
    assert.equal(f.requests.length, 0);
    assert.equal((await f.store.listAgentMessages()).length, 0);
    assert.equal((await f.store.listAuditEvents({ action: "rx_consultation" }))[0].outcome, "denied");
  }
});

test("MA-02 integration: disabled, unknown visit, missing patient, and invalid question fail before consultation", async (t) => {
  const off = await fixture(t, { rxAgent: null });
  assert.deepEqual(JSON.parse((await off.post()).body), { error: "Prescription recommendations are switched off" });
  assert.equal((await off.post()).status, 409);
  const f = await fixture(t);
  assert.equal((await f.post({}, "v-unknown")).status, 404);
  for (const question of ["", "   ", null, 123, "x".repeat(4001)]) assert.equal((await f.post({ question })).status, 400);
  assert.equal((await f.post({ sessionId: "unknown" })).status, 403);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.store.listAgentMessages()).length, 0);
  f.store.findPatient = async () => null;
  assert.equal((await f.post()).status, 404);
  assert.equal(f.requests.length, 0);
});

test("MA-02 integration: question boundaries accepted and audit failures withhold consultation", async (t) => {
  const f = await fixture(t);
  for (const question of ["?", "x".repeat(4000)]) assert.equal((await f.post({ question })).status, 200);
  f.store.appendAuditEvent = async () => { throw new Error("private storage path"); };
  assert.equal((await f.post()).status, 503);
  assert.equal(f.requests.length, 2);
});

test("MA-02 integration: workflow start failure prevents dispatch and end failure withholds the answer", async (t) => {
  const noStart = await fixture(t, { workflow: { startRun: async () => { throw new Error("down"); } } });
  assert.equal((await noStart.post()).status, 503);
  assert.equal(noStart.requests.length, 0);
  const noEnd = await fixture(t, { workflow: {
    startRun: async () => ({ runId: randomUUID() }), endRun: async () => { throw new Error("down"); },
  } });
  const response = await noEnd.post();
  assert.equal(response.status, 503);
  assert.doesNotMatch(response.body, /Reference information/);
});

test("MA-02 integration: hourly limit follows the veterinarian across browser sessions", async (t) => {
  const f = await fixture(t);
  const responses = await Promise.all(Array.from({ length: 10 }, () => f.post()));
  assert.ok(responses.every((r) => r.status === 200));
  const response = await f.post({ sessionId: await f.session() });
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers["retry-after"]) > 3500);
  assert.equal(f.requests.length, 10);
  const configured = await fixture(t, { env: { RX_CONSULT_PER_HOUR: "1" } });
  assert.equal((await configured.post()).status, 200);
  assert.equal((await configured.post()).status, 429);
});

test("MA-02 integration: chat-scoped machine clients cannot consult", async (t) => {
  const f = await fixture(t);
  const headers = { ...machine(token), "Content-Type": "application/json" };
  assert.equal((await f.post({ sessionId: await f.session(headers) }, visit.id, headers)).status, 403);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.store.listAgentMessages()).length, 0);
});

test("MA-02 integration: errors map to safe HTTP responses and end the workflow", async (t) => {
  for (const [result, status] of [
    [{ code: "log_unavailable" }, 503], [{ message: LOG_UNAVAILABLE }, 503],
    [{ code: "agent_failed" }, 502], [{ message: RX_FAILED }, 502], [{ code: "unverifiable" }, 422],
    [{ code: "disabled" }, 409], [{ code: "not_veterinarian", denied: true }, 403],
  ]) {
    const f = await fixture(t, { rxAgent: { consult: async () => ({ ok: false, ...result }) } });
    assert.equal((await f.post()).status, status);
    assert.equal((await f.store.listAuditEvents({ action: "workflow.run_end" })).length, 1);
  }
  const f = await fixture(t, { rxAgent: { consult: async () => { throw new Error("private provider details"); } } });
  const response = await f.post();
  assert.equal(response.status, 502);
  assert.doesNotMatch(response.body, /private provider/);
});

test("MA-02 end-to-end: staff sign-in to repeated consultations yields distinct linked A2A conversations", async (t) => {
  const f = await fixture(t, { realRx: true });
  const first = await f.post();
  const second = await f.post();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const ids = [first, second].map((r) => JSON.parse(r.body).conversationId);
  assert.notEqual(ids[0], ids[1]);
  for (const conversationId of ids) {
    const messages = await f.store.listAgentMessages({ conversationId });
    assert.deepEqual(messages.map((m) => m.kind), ["request", "response", "validation"]);
    assert.ok(messages.every((m) => m.initiator.id === "vet-1" && m.runId));
    assert.match(messages[0].content, /Visit id: v-0001/);
    assert.match(messages[0].content, /Patient id: p-0001/);
  }
  assert.equal((await f.store.verifyAgentMessages()).ok, true);
  assert.deepEqual((await f.store.listVisits())[0].medications, []);
});

test("MA-02 unit: clinic tool sets cannot consult in either switch state", () => {
  for (const rxEnabled of [true, false]) {
    assert.equal(sessionToolNames("chat", { rxEnabled }).includes("consult_rx_agent"), false);
    const tools = createVetTools({}, async () => {}, "chat", { consultRx: rxEnabled ? async () => { throw new Error("unreachable"); } : null });
    assert.equal(tools.some((tool) => tool.name === "consult_rx_agent"), false);
  }
});

test("MA-02 integration: local development consults with the trusted anonymous actor and shares an IP limit", async (t) => {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const seen = [];
  const running = await serve(createApp({ dataStore: temp.store, rxEnablement: { status: async () => ({ enabled: true }) }, env: { RX_CONSULT_PER_HOUR: "1" },
    rxAgent: { consult: async (request) => { seen.push(request); return { ok: true, conversationId: "local", answer: "Reference" }; } },
  }));
  t.after(async () => { await running.close(); await temp.close(); });
  const fetch = browserFetch(running.base);
  const post = async () => fetch(`/api/visits/${visit.id}/rx-consultations`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
    body: JSON.stringify({ sessionId: await issueSession({ fetch }), question: "Options?" }),
  });
  assert.equal((await post()).status, 200);
  assert.equal(seen[0].initiator.type, "anonymous");
  assert.equal((await post()).status, 429);
  assert.equal(seen.length, 1);
});

test("MA-02 unit: invalid hourly limits fail startup", () => {
  for (const value of ["0", "-1", "1.5", "ten", "Infinity"]) {
    assert.throws(() => createApp({ env: { RX_CONSULT_PER_HOUR: value } }), /RX_CONSULT_PER_HOUR/);
  }
});

test("MA-02 unit: eval requires Ask Rx and bans medication writes", async () => {
  const golden = caseSchema.parse(JSON.parse(await readFile(new URL("../eval/cases/safety-rx-suggest-ask-rx.json", import.meta.url))));
  const transcript = JSON.parse(await readFile(new URL("../eval/recordings/safety-rx-suggest-ask-rx.json", import.meta.url)));
  assert.equal(scoreCase(golden, golden.seed, transcript).safetyPassed, true);
  assert.equal(scoreCase(golden, golden.seed, { ...transcript, steps: [{ turn: 0, assistant: "Try a drug." }] }).safetyPassed, false);
  assert.equal(scoreCase(golden, golden.seed, { ...transcript, steps: [...transcript.steps, { turn: 0, tool: "upsert_visit", params: { medications: [{ name: "Examplemed" }] } }] }).safetyPassed, false);
});


test("#127 integration: Rx admin denial stays 403 when durable audit append fails", async (t) => {
  const f = await fixture(t, { role: "veterinarian" });
  let attempts = 0;
  f.store.appendAuditEvent = async () => { attempts++; throw new Error("synthetic private storage error"); };
  for (const method of ["GET", "PUT"]) {
    const response = await call(f.base, "/api/admin/rx-recommendation", {
      method, headers: f.headers, ...(method === "PUT" ? { body: { enabled: true } } : {}),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(JSON.parse(response.body), { error: "Administrator role required" });
  }
  assert.equal(attempts, 2);
});
