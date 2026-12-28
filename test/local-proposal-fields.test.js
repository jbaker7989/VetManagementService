import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { createTempStore } from "./helpers/app.js";
import { call, ORIGIN, serve } from "./helpers/audit-history.js";
import { noCanaries, ownerContact, patient, staffAndPrice, toolResult, visit } from "./helpers/model-data-governance.js";

const privateOwner = { name: "Local Owner Canary", ...ownerContact };
const localVet = "Local Vet Canary";
const line = { item: "Local exam", type: "vet-fee", amount: 72.91 };

test("#193 unit AC1: local fields merge only against the corresponding tool and entry positions", async () => {
  const { mergeLocalProposalFields } = await import("../lib/localProposalFields.js");
  assert.deepEqual(mergeLocalProposalFields("upsert_patient", { id: patient.id, name: patient.name }, { owner: privateOwner }),
    { id: patient.id, name: patient.name, owner: privateOwner });
  const params = { id: visit.id, treatmentLog: [{ note: "Checked paw" }], medications: [{ name: "Synthetic", dosage: "10 mg" }] };
  assert.deepEqual(mergeLocalProposalFields("upsert_visit", params, { assignedVeterinarian: localVet, performedBy: [localVet], prescribedBy: [null], costs: [line] }),
    { ...params, assignedVeterinarian: localVet, treatmentLog: [{ note: "Checked paw", performedBy: localVet }], costs: [line] });
  for (const invalid of [{ id: "different" }, { performedBy: [localVet, "Other"] }, { performedBy: [localVet], costs: [{ ...line, amount: 12.345 }] }]) {
    assert.throws(() => mergeLocalProposalFields("upsert_visit", params, invalid), { code: "LOCAL_FIELDS_INVALID" });
  }
  assert.throws(() => mergeLocalProposalFields("upsert_visit", params, {}), { code: "LOCAL_FIELDS_INVALID" });
});

async function fixture(t, tool, params) {
  const temp = await createTempStore({ patients: [patient], visits: [visit] });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  const pending = Promise.withResolvers();
  const captured = [];
  const approvals = { ...gate, propose: (sessionId, name, args, source, actor, trace) =>
    gate.propose(sessionId, name, args, source, actor, { ...trace, onRecorded: pending.resolve }) };
  const server = await serve(createApp({
    dataStore: temp.store, approvals, env: { VET_MODE: "development", ALLOWED_ORIGINS: ORIGIN },
    getSession: async (sessionId, context, actor, run) => {
      const tools = createSessionTools({ store: temp.store, approvals, sessionId, actor, context, currentRun: () => run });
      let onEvent;
      return { subscribe(listener) { onEvent = listener; return () => {}; }, async prompt(prompt) {
        const result = await toolResult(tools, tool, params);
        captured.push({ prompt, result });
        onEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Review complete" } });
      } };
    },
  }));
  t.after(async () => { await gate.cancelAll(); await server.close(); await temp.close(); });
  const request = (route, body) => call(server.base, route, { method: body === undefined ? "GET" : "POST",
    headers: { Origin: ORIGIN, "X-Requested-With": "vet-agent", "Content-Type": "application/json" }, body });
  const session = await request("/api/session", {});
  assert.equal(session.status, 200, session.body);
  const { sessionId } = JSON.parse(session.body);
  const post = (route, payload) => request(route, { sessionId, ...payload });
  return { ...temp, gate, pending: pending.promise, captured, request, post, sessionId };
}

async function reviewed(fixture, turn) {
  const { id } = await Promise.race([fixture.pending, turn.then(({ status, body }) => assert.fail(`Turn ended with ${status} before recording the proposal: ${body}`))]);
  await fixture.gate.whenRecorded(id);
  const queued = await fixture.request(`/api/actions?sessionId=${fixture.sessionId}`);
  assert.equal(queued.status, 200);
  return JSON.parse(queued.body).find((action) => action.id === id);
}

function completedTurn({ body }) {
  const events = body.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.filter(({ type }) => type === "text").map(({ delta }) => delta).join(""), "Review complete");
  assert.equal(events.at(-1).type, "done");
}

test("#193 e2e AC1: chat bill and staff fields are applied only through the reviewed local payload", { timeout: 10000 }, async (t) => {
  const f = await fixture(t, "upsert_visit", { id: visit.id, treatmentLog: [{ note: "Clinical assessment" }] });
  const turn = f.post("/api/chat", { message: "Review a clinical note and revise the bill" });
  const action = await reviewed(f, turn);
  assert.deepEqual(action.localEntry, { kind: "visit", costs: [{ item: "Exam", type: "vet-fee", amount: 193.42 }] });
  const location = `/api/actions/${action.id}/approve`;
  const refused = await f.post(location, { localFields: { id: "different", performedBy: [localVet] } });
  assert.equal(refused.status, 422);
  assert.equal((await f.store.listVisits())[0].totalCost, 193.42);
  const approved = await f.post(location, { localFields: { assignedVeterinarian: localVet, performedBy: [localVet], costs: [line] } });
  assert.equal(approved.status, 200);
  completedTurn(await turn);
  const [saved] = await f.store.listVisits();
  assert.equal(saved.assignedVeterinarian, localVet);
  assert.deepEqual(saved.treatmentLog.at(-1), { note: "Clinical assessment", performedBy: localVet });
  assert.deepEqual(saved.costs[0], line);
  assert.equal(saved.totalCost, 80.20);
  assert.equal(f.captured.length, 1);
  noCanaries(f.captured, { ...staffAndPrice, localVet, localPrice: line.amount, localTotal: saved.totalCost });
});

for (const source of ["chat", "intake"]) {
  test(`#193 e2e AC1: ${source} keeps locally entered owner details on the reviewed patient only`, { timeout: 10000 }, async (t) => {
    const f = await fixture(t, "upsert_patient", source === "chat" ? { id: patient.id, breed: "Mixed" } : { name: "New Pet", species: "dog" });
    const turn = source === "chat" ? f.post("/api/chat", { message: "Update patient details" })
      : f.post("/api/upload", { filename: "clinical.txt", content: `New Pet, dog. Call ${ownerContact.phone} or ${ownerContact.email}.` });
    const action = await reviewed(f, turn);
    assert.deepEqual(action.localEntry, source === "chat" ? { kind: "patient", existing: true } : { kind: "patient" });
    assert.equal((await f.post(`/api/actions/${action.id}/approve`, { localFields: { owner: privateOwner } })).status, 200);
    completedTurn(await turn);
    const saved = await f.store.findPatient(source === "chat" ? { id: patient.id } : { name: "New Pet" });
    for (const [key, value] of Object.entries(privateOwner)) assert.equal(saved.owner[key], value);
    assert.equal(f.captured.length, 1);
    noCanaries(f.captured, { ...ownerContact, name: privateOwner.name });
  });
}

test("#193 integration AC1: local payload is refused for a proposal produced outside the clinic model session", async (t) => {
  const temp = await createTempStore({ patients: [patient] });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  t.after(async () => { await gate.cancelAll(); await temp.close(); });
  const recorded = Promise.withResolvers();
  const proposal = gate.propose("s", "upsert_patient", { id: patient.id, breed: "Mixed" }, "ui", null, { onRecorded: recorded.resolve });
  const { id } = await recorded.promise;
  await gate.whenRecorded(id);
  await assert.rejects(gate.approve("s", id, null, { localFields: { owner: privateOwner } }), { code: "LOCAL_FIELDS_INVALID" });
  assert.equal((await temp.store.findPatient({ id: patient.id })).owner.name, patient.owner.name);
  await gate.reject("s", id);
  await proposal;
});
