// #34 end to end: the real HTTP app, the MCP integration proposal route and the staff approval route.
// An MCP proposal goes stale because of a newer edit; the staff approval is refused with 409 conflict,
// the MCP client sees status "conflict", the newer edit survives and the audit trail carries no values.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createTempStore } from "./helpers/app.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";

const token = "c".repeat(40);
const clients = JSON.stringify([{ id: "mcp", sha256: createHash("sha256").update(token).digest("hex"), permissions: ["propose"] }]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn) { for (let n = 0; n < 300; n++) { const value = await fn(); if (value) return value; await sleep(10); } throw new Error("Timed out"); }

async function fixture(t) {
  const temp = await createTempStore({
    patients: [{ id: "p", name: "Dog", species: "dog", owner: { name: "Owner", phone: "555-0100" } }],
    visits: [{ id: "v", patientId: "p", status: "checked-in", diagnosis: "Original diagnosis" }],
  });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000, diagnostics: () => {} });
  const sessions = createSessionRegistry({ idleMs: 60000 });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions, env: { HOST: "127.0.0.1", VET_API_CLIENTS: clients } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await temp.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const machine = (route, body) => fetch(url + route, { method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const browser = (route, body) => fetch(url + route, { method: body ? "POST" : "GET",
    headers: { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const sessionId = (await (await browser("/api/session", {})).json()).sessionId;
  return { ...temp, machine, browser, sessionId };
}

async function mcpProposal(f, tool, params) {
  const response = await f.machine("/api/integrations/proposals", { tool, params });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  await waitFor(async () => (await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json()).some((action) => action.id === id));
  return id;
}
const finalStatus = (f, id) => waitFor(async () => { const r = await (await f.machine(`/api/integrations/proposals/${id}`)).json(); return r.status !== "pending" && r; });

test("e2e: a stale MCP visit proposal approved over HTTP gives 409 conflict, MCP status conflict, and the newer edit survives", async (t) => {
  const f = await fixture(t);
  const id = await mcpProposal(f, "upsert_visit", { id: "v", diagnosis: "Proposed diagnosis" });
  await sleep(5);
  await f.store.upsertVisit({ id: "v", diagnosis: "Newer diagnosis" }, { source: "ui" });

  const response = await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "conflict");
  assert.match(body.error, /changed since the proposal/);
  assert.doesNotMatch(body.error, /diagnosis/i, "the refusal carries no record values");

  const result = await finalStatus(f, id);
  assert.equal(result.status, "conflict");
  assert.equal(result.record, undefined);
  assert.equal((await f.store.listVisits())[0].diagnosis, "Newer diagnosis");
  assert.equal((await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json()).some((action) => action.id === id), false,
    "the conflicted proposal has left the review queue");

  const events = await f.store.listAuditEvents();
  const apply = events.find((event) => event.action === "approval_apply" && event.target?.id === id);
  assert.equal(apply?.metadata.reason, "conflict");
  assert.ok(events.some((event) => event.action === "approval.conflict" && event.target?.id === id));
  const trail = JSON.stringify(events.filter((event) => event.target?.id === id));
  assert.doesNotMatch(trail, /Proposed diagnosis|Newer diagnosis/, "no field values in the approval audit trail");
});

test("e2e: a stale MCP patient proposal conflicts the same way", async (t) => {
  const f = await fixture(t);
  const id = await mcpProposal(f, "upsert_patient", { id: "p", owner: { phone: "555-0111" } });
  await sleep(5);
  await f.store.upsertPatient({ id: "p", owner: { phone: "555-0199" } });
  assert.equal((await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId })).status, 409);
  assert.equal((await finalStatus(f, id)).status, "conflict");
  assert.equal((await f.store.findPatient({ id: "p" })).owner.phone, "555-0199");
});

test("e2e: an MCP proposal with no edit in between is approved over HTTP and saved", async (t) => {
  const f = await fixture(t);
  const id = await mcpProposal(f, "upsert_visit", { id: "v", diagnosis: "Proposed diagnosis" });
  assert.equal((await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId })).status, 200);
  assert.equal((await finalStatus(f, id)).status, "approved");
  assert.equal((await f.store.listVisits())[0].diagnosis, "Proposed diagnosis");
});
