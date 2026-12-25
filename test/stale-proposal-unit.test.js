// #34 unit: a proposal records the version of the record it was based on (K3), the store refuses a stale
// version inside the save transaction, and the conflict is reported to the gate's callers, the agent and MCP.
import test from "node:test";
import assert from "node:assert/strict";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createVetTools } from "../lib/tools.js";
import { createIntegrationProposals, awaitIntegrationProposal } from "../lib/integrationProposals.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";
import { createTempStore } from "./helpers/app.js";

const PATIENT = { id: "p-0001", name: "Rex", species: "dog", owner: { name: "Owner" }, updatedAt: "2026-12-01T10:00:00.000Z" };
const VISIT = { id: "v-0001", patientId: "p-0001", status: "checked-in", updatedAt: "2026-12-01T11:00:00.000Z" };
const conflictError = () => Object.assign(new Error("This record changed since the proposal; review the current record. Nothing was saved."),
  { code: "PROPOSAL_CONFLICT", status: 409 });

// A store and workflow double: captures the context the gate applies with, and every audit append and terminal.
function doubles({ applyError } = {}) {
  const applied = [], audits = [], terminals = [];
  const apply = async (params, context) => {
    applied.push({ params, context });
    if (applyError) throw applyError();
    return { id: params.id ?? "new-1", ...params };
  };
  const store = {
    findPatient: async ({ id }) => (id === PATIENT.id ? structuredClone(PATIENT) : null),
    listVisits: async () => [structuredClone(VISIT)],
    upsertPatient: apply, upsertVisit: apply,
    appendAuditEvent: async (input) => { audits.push(input); return { eventId: `audit-${audits.length}` }; },
  };
  const workflow = {
    executor: { type: "system", id: "agent-executor" },
    proposal: async () => ({ eventId: "proposal-event" }),
    proposalTerminal: async (input) => { terminals.push(input); },
  };
  return { store, workflow, applied, audits, terminals };
}

async function proposeAndApprove(gate, tool, params) {
  const outcome = gate.propose("s1", tool, params, "chat");
  let queued;
  for (let i = 0; i < 400 && !(queued = (await gate.list("s1"))[0]); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await gate.whenRecorded(queued.id);
  let error = null;
  try { await gate.approve("s1", queued.id); } catch (caught) { error = caught; }
  return { id: queued.id, outcome: await outcome, error };
}

test("unit: an update proposal records baseVersion from the record it was based on and applies with it", async () => {
  for (const [tool, params, base] of [
    ["upsert_patient", { id: PATIENT.id, name: "Rex II" }, { collection: "patients", id: PATIENT.id, updatedAt: PATIENT.updatedAt }],
    ["upsert_visit", { id: VISIT.id, diagnosis: "Otitis" }, { collection: "visits", id: VISIT.id, updatedAt: VISIT.updatedAt }],
  ]) {
    const d = doubles();
    const gate = createApprovalGate({ store: d.store, workflow: d.workflow });
    const { outcome } = await proposeAndApprove(gate, tool, params);
    assert.equal(outcome.approved, true);
    assert.deepEqual(d.applied[0].context.baseVersion, base, `${tool} carries its baseVersion into the store`);
  }
});

test("unit: a new-record proposal records baseVersion { id: null }", async () => {
  for (const [tool, params, collection] of [
    ["upsert_patient", { name: "Newcomer", species: "cat" }, "patients"],
    ["upsert_visit", { patientId: PATIENT.id, reasonForVisit: "Check" }, "visits"],
  ]) {
    const d = doubles();
    const gate = createApprovalGate({ store: d.store, workflow: d.workflow });
    const { outcome } = await proposeAndApprove(gate, tool, params);
    assert.equal(outcome.approved, true);
    assert.deepEqual(d.applied[0].context.baseVersion, { collection, id: null });
  }
});

test("unit: the gate turns a store conflict into a conflict outcome, approval.conflict and a failed/conflict terminal", async () => {
  const d = doubles({ applyError: conflictError });
  const gate = createApprovalGate({ store: d.store, workflow: d.workflow });
  const { id, outcome, error } = await proposeAndApprove(gate, "upsert_visit", { id: VISIT.id, diagnosis: "Secret diagnosis" });
  assert.equal(error?.code, "PROPOSAL_CONFLICT", "the HTTP route still learns why the apply failed");
  assert.equal(outcome.approved, false);
  assert.equal(outcome.code, "conflict");
  assert.match(outcome.reason, /changed since/);
  assert.equal(d.terminals.length, 1);
  assert.equal(d.terminals[0].terminal, "failed");
  assert.equal(d.terminals[0].reason, "conflict");
  const conflict = d.audits.find((event) => event.action === "approval.conflict");
  assert.ok(conflict, "approval.conflict is audited");
  assert.equal(conflict.outcome, "denied");
  assert.deepEqual(conflict.target, { type: "approval_action", id });
  assert.deepEqual(conflict.metadata, { collection: "visits", reason: "conflict", source: "chat" });
  assert.doesNotMatch(JSON.stringify(conflict), /Secret diagnosis|Otitis/, "no field values in the audit event");
  assert.equal((await gate.list("s1")).length, 0, "the proposal has left the queue");
});

test("unit: an audit outage while recording the conflict still settles the proposal as a conflict", async () => {
  const d = doubles({ applyError: conflictError });
  d.store.appendAuditEvent = async () => { throw Object.assign(new Error("down"), { code: "AUDIT_UNAVAILABLE" }); };
  const gate = createApprovalGate({ store: d.store, workflow: d.workflow, diagnostics: () => {} });
  const { outcome, error } = await proposeAndApprove(gate, "upsert_patient", { id: PATIENT.id, name: "Rex II" });
  assert.equal(error?.code, "PROPOSAL_CONFLICT");
  assert.equal(outcome.code, "conflict");
  assert.equal(d.terminals[0].reason, "conflict");
});

test("unit: the store refuses a stale or mismatched baseVersion and saves with a current one", async (t) => {
  const temp = await createTempStore({ patients: [structuredClone(PATIENT)], visits: [structuredClone(VISIT)] });
  t.after(() => temp.close());
  const stale = [
    { collection: "visits", id: VISIT.id, updatedAt: "2026-11-30T00:00:00.000Z" }, // another version
    { collection: "patients", id: VISIT.id, updatedAt: VISIT.updatedAt }, // wrong collection
    { collection: "visits", id: "v-9999", updatedAt: VISIT.updatedAt }, // another record
    { collection: "visits", id: null }, // proposed as a new record
  ];
  for (const baseVersion of stale) {
    await assert.rejects(temp.store.upsertVisit({ id: VISIT.id, diagnosis: "Stale" }, { baseVersion }),
      (error) => error.code === "PROPOSAL_CONFLICT" && error.status === 409, JSON.stringify(baseVersion));
  }
  assert.equal((await temp.store.listVisits())[0].diagnosis, undefined, "nothing was saved");
  assert.equal((await temp.store.listAuditEvents()).filter((event) => event.action === "visit.update").length, 0, "no change event");
  await assert.rejects(temp.store.upsertVisit({ id: VISIT.id, diagnosis: "x" }, { baseVersion: { collection: "visits" } }), /baseVersion/,
    "a malformed baseVersion is refused");
  const saved = await temp.store.upsertVisit({ id: VISIT.id, diagnosis: "Current" },
    { baseVersion: { collection: "visits", id: VISIT.id, updatedAt: VISIT.updatedAt } });
  assert.equal(saved.diagnosis, "Current");
  const created = await temp.store.upsertPatient({ name: "Newcomer", species: "cat" }, { baseVersion: { collection: "patients", id: null } });
  assert.ok(created.id);
  await assert.rejects(temp.store.upsertPatient({ id: PATIENT.id, name: "Old copy" }, { baseVersion: { collection: "patients", id: PATIENT.id, updatedAt: null } }),
    (error) => error.code === "PROPOSAL_CONFLICT", "a record that gained a version since the proposal conflicts");
});

test("unit: the agent is told the record changed and to review it", async () => {
  const conflict = { approved: false, code: "conflict", reason: "the record changed since the proposal" };
  const tools = createVetTools({}, async () => conflict, "chat");
  const upsert = tools.find((tool) => tool.name === "upsert_patient");
  const text = (await upsert.execute("call-1", { id: PATIENT.id, name: "Rex II" })).content[0].text;
  assert.match(text, /changed since (this|the) proposal/i);
  assert.match(text, /current record/i);
  assert.match(text, /Nothing was saved/);
});

test("unit: the MCP bridge reports conflict, and the polling client treats it as final", async () => {
  let settle;
  const sessions = createSessionRegistry({ idleMs: 60000 });
  const approvals = { propose(_s, _t, _p, _source, _actor, trace) { return new Promise((resolve) => { settle = resolve; trace.onRecorded({ id: "a" }); }); } };
  const bridge = createIntegrationProposals({ approvals, sessions, workflow: { startRun: async () => ({}), endRun: async () => {} } });
  assert.deepEqual(await bridge.propose({ clientId: "mcp", tool: "upsert_patient", params: {} }), { id: "a" });
  settle({ approved: false, code: "conflict", reason: "the record changed since the proposal" });
  // #139: outcomes are durable and get() is async; wait (bounded) for the settle to land.
  let outcome;
  for (let i = 0; i < 400 && (outcome = await bridge.get("a", "mcp"))?.status !== "conflict"; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(outcome?.status, "conflict");
  let calls = 0;
  const result = await awaitIntegrationProposal({ url: "http://localhost", token: "t".repeat(40), tool: "upsert_patient", params: {},
    fetchImpl: async () => ({ ok: true, json: async () => (++calls === 1 ? { id: "proposal-1" } : { status: "conflict" }) }) });
  assert.equal(result.status, "conflict");
  assert.equal(calls, 2);
});
