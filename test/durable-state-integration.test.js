// #139 DB-06 integration tests: real SQLite clinic authority, real HTTP app. A "restart" closes the store and opens
// a new one (and a new gate and app) over the same clinic directory; a "second process" is a second store on the
// same file at the same time. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createApp } from "../server.js";
import { createStore } from "../lib/store.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createIntegrationProposals } from "../lib/integrationProposals.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";
import { createWorkflowAudit, recoverInterruptedWorkflows } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";

const reopen = (temp) => createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, clinicLocation: TEST_CLINIC_LOCATION });
const stateOf = (store) => createDurableState({ authority: store.authority });
const gateFor = (store, options = {}) => createApprovalGate({ store, state: stateOf(store), timeoutMs: 60000, ...options });
const recovery = { type: "system", id: "recovery-test" };

async function serve(t, store, approvals) {
  const server = createApp({ dataStore: store, approvals, env: { HOST: "127.0.0.1" } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const fetch = browserFetch(url);
  const post = async (route, body) => fetch(route, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
  return { url, fetch, post };
}
const lines = async (response) => (await response.text()).trim().split("\n").map((line) => JSON.parse(line));

test("integration: the process store exposes its authority read-only for durable state", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  assert.equal(typeof temp.store.authority?.write, "function");
  assert.throws(() => { "use strict"; temp.store.authority = null; });
});

test("integration: a chat session survives a restart, and a pending upload is single use across two processes", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const first = await serve(t, temp.store, gateFor(temp.store));
  const sessionId = (await (await first.post("/api/session", {})).json()).sessionId;

  const second = reopen(temp);
  t.after(() => second.close());
  const other = await serve(t, second, gateFor(second));
  assert.equal((await (await other.post("/api/session", { sessionId })).json()).sessionId, sessionId, "the other process resumes the session");

  const upload = await lines(await first.post("/api/upload", { sessionId, filename: "patients.csv", content: "name,species\nSynthetic Dog,dog\n" }));
  const { pendingId } = upload.find((event) => event.type === "preview");
  assert.equal(typeof pendingId, "string");
  const confirmed = await lines(await other.post("/api/upload/confirm", { sessionId, pendingId }));
  assert.equal(confirmed.find((event) => event.type === "summary").created, 1);
  const replay = await first.post("/api/upload/confirm", { sessionId, pendingId });
  assert.equal(replay.status, 404, "the first process cannot confirm it again");
  assert.equal((await temp.store.listPatients()).length, 1);
});

test("integration: a pending approval survives a restart, is listed and approved by the new process, and recovery leaves it open", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p1", name: "Synthetic Cat", species: "cat", owner: { name: "Owner" } }] });
  t.after(() => temp.close());
  const gate = gateFor(temp.store);
  const sessions = createSessionRegistry({ idleMs: 60000, state: stateOf(temp.store) });
  const sessionId = await sessions.issue();
  let proposalId;
  const outcome = new Promise((resolve) => {
    gate.propose(sessionId, "upsert_patient", { id: "p1", name: "Synthetic Cat Renamed" }, "chat", undefined, { onRecorded: ({ id }) => { proposalId = id; resolve(); } });
  });
  await outcome;
  await gate.whenRecorded(proposalId);
  await gate.releaseLocal();
  await temp.store.close();

  // Restart: a new store, gate and recovery over the same clinic directory.
  const store = reopen(temp);
  t.after(() => store.close());
  const restarted = gateFor(store);
  const live = await restarted.liveWork();
  assert.equal(live.proposalIds.has(proposalId), true);
  const result = await recoverInterruptedWorkflows({ dataStore: store, actor: recovery, isLive: ({ proposalId: id, runId }) => live.proposalIds.has(id) || live.runIds.has(runId) });
  assert.equal(result.closedProposals, 0, "restart recovery does not cancel a pending approval");

  const listed = await restarted.listForStaff(sessionId, async () => false);
  assert.deepEqual(listed.map((action) => action.id), [proposalId]);
  assert.equal(listed[0].summary, "Update patient Synthetic Cat (p1)");
  assert.equal((await restarted.describe(proposalId)).runId, null);
  assert.equal(await restarted.approve(sessionId, proposalId, { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" }), true);
  await restarted.whenSettled(proposalId);
  assert.equal((await store.findPatient({ id: "p1" })).name, "Synthetic Cat Renamed");
  const terminals = (await store.listAuditEvents({ requestId: proposalId })).filter((event) => event.action === "workflow.proposal_terminal");
  assert.deepEqual(terminals.map((event) => event.metadata.terminal), ["approved"]);
  assert.equal(await restarted.approve(sessionId, proposalId, null), false, "a decided proposal cannot be decided again");
  assert.deepEqual(await restarted.list(sessionId), []);
});

test("integration: two processes cannot both settle one proposal; expiry is recorded once by the sweep", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p1", name: "Synthetic Dog", species: "dog", owner: { name: "Owner" } }] });
  t.after(() => temp.close());
  const second = reopen(temp);
  t.after(() => second.close());
  let clock = Date.now();
  const a = gateFor(temp.store, { timeoutMs: 50, now: () => clock });
  const b = gateFor(second, { timeoutMs: 50, now: () => clock });
  const ids = [];
  for (const name of ["One", "Two"]) {
    await new Promise((resolve) => a.propose("s1", "upsert_patient", { id: "p1", name }, "chat", undefined, { onRecorded: ({ id }) => { ids.push(id); resolve(); } }));
    await a.whenRecorded(ids.at(-1));
  }
  await a.releaseLocal();
  // Sequential: one node:sqlite process waits for another's file lock synchronously, so in-process "replicas" take turns.
  assert.equal(await b.reject("s1", ids[0], null), true);
  await b.whenSettled(ids[0]);
  assert.equal(await a.reject("s1", ids[0], null), false, "the other process cannot settle it again");
  await new Promise((resolve) => setTimeout(resolve, 80));
  clock += 1000;
  assert.equal(await a.sweepExpired(), 1);
  assert.equal(await b.sweepExpired(), 0);
  for (const id of ids) {
    const terminals = (await temp.store.listAuditEvents({ requestId: id })).filter((event) => event.action === "workflow.proposal_terminal");
    assert.deepEqual(terminals.map((event) => event.metadata.terminal), [id === ids[0] ? "rejected" : "expired"]);
  }
});

test("integration: an MCP proposal outcome is durable and readable after a restart", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p1", name: "Synthetic Dog", species: "dog", owner: { name: "Owner" } }] });
  t.after(() => temp.close());
  const state = stateOf(temp.store);
  const gate = gateFor(temp.store);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: { type: "system", id: "agent" } });
  const sessions = createSessionRegistry({ idleMs: 60000, state });
  const bridge = createIntegrationProposals({ approvals: gate, sessions, workflow, state });
  const { id } = await bridge.propose({ clientId: "mcp-client", actor: { type: "integration", id: "mcp-client", clinicId: null, role: "integration", scopes: ["propose"] }, tool: "upsert_patient", params: { id: "p1", name: "Synthetic Dog Two" } });
  await gate.whenRecorded(id);
  assert.equal((await bridge.get(id, "mcp-client")).status, "pending");
  assert.equal(await bridge.get(id, "other-client"), null);
  await gate.releaseLocal();

  const store = reopen(temp);
  t.after(() => store.close());
  const restartedState = stateOf(store);
  const restartedGate = gateFor(store);
  const restartedSessions = createSessionRegistry({ idleMs: 60000, state: restartedState });
  const restartedBridge = createIntegrationProposals({ approvals: restartedGate, sessions: restartedSessions, workflow, state: restartedState });
  assert.equal((await restartedBridge.get(id, "mcp-client")).status, "pending");
  const owner = await restartedGate.sessionForStaff(id, "staff-session", restartedSessions.isMachine);
  assert.ok(owner, "the integration proposal is reviewable after the restart");
  assert.equal(await restartedGate.approve(owner, id, { type: "staff", id: "vet-1", clinicId: null, role: "admin" }), true);
  await restartedGate.whenSettled(id);
  const outcome = await restartedBridge.get(id, "mcp-client");
  assert.equal(outcome.status, "approved");
  assert.equal(outcome.record.name, "Synthetic Dog Two");
});

test("integration: server shutdown no longer cancels pending approvals; the sweep runs on the recovery interval", async () => {
  const source = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /cancelAll\(/);
  // #179: the sweep now runs on the recovery interval under its clinic-scoped schedule lease (lib/scheduledWork.js).
  assert.match(source, /const sweepExpired = async \(claim\) => \{[\s\S]*?durableState\.sweep\(\);\s*await approvalGate\.sweepExpired\(\);[\s\S]*?scheduler\.every\("expired-sweep", recoveryIntervalMs, sweepExpired/);
});
