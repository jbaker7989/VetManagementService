// #151 end to end: the real HTTP app with durable approval state, the MCP integration proposal route and the staff
// approval route. The server's save clock is frozen, so a newer staff edit has the same updatedAt as the record the
// proposal was based on. Approval must be refused with 409 conflict, the newer values must be unchanged and the
// proposal must have exactly one terminal outcome. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createTempStore } from "./helpers/app.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";

const FROZEN = Date.parse("2026-12-26T10:00:00.000Z");
const token = "d".repeat(40);
const clients = JSON.stringify([{ id: "mcp", sha256: createHash("sha256").update(token).digest("hex"), permissions: ["propose"] }]);
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(fn) { for (let n = 0; n < 2000; n++) { const value = await fn(); if (value) return value; await turn(); } throw new Error("Timed out"); }

async function fixture(t) {
  const temp = await createTempStore({
    patients: [{ id: "p", name: "Synthetic Dog", species: "dog", owner: { name: "Synthetic Owner", phone: "555-0100" } }],
    visits: [{ id: "v", patientId: "p", status: "checked-in", diagnosis: "Original diagnosis" }],
  });
  const state = createDurableState({ authority: temp.store.authority });
  const gate = createApprovalGate({ store: temp.store, state, timeoutMs: 60000, diagnostics: () => {} });
  const sessions = createSessionRegistry({ idleMs: 60000 });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions, env: { HOST: "127.0.0.1", VET_API_CLIENTS: clients } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await gate.releaseLocal(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await temp.close(); });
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
const terminalsOf = async (f, id) => (await f.store.listAuditEvents())
  .filter((event) => event.action === "workflow.proposal_terminal" && event.target?.id === id).map((event) => event.metadata.terminal);

test("e2e: AC1/AC3 a same-millisecond staff edit makes an MCP visit proposal conflict over HTTP; the newer values survive", async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
  const editA = await f.store.upsertVisit({ id: "v", diagnosis: "Edit A diagnosis" }, { source: "ui" });
  const id = await mcpProposal(f, "upsert_visit", { id: "v", diagnosis: "Proposed diagnosis" });
  const editB = await f.store.upsertVisit({ id: "v", diagnosis: "Edit B diagnosis" }, { source: "ui" });
  assert.equal(editB.updatedAt, editA.updatedAt, "both edits share one millisecond");

  const response = await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "conflict");
  assert.doesNotMatch(body.error, /diagnosis/i, "the refusal carries no record values");

  assert.equal((await finalStatus(f, id)).status, "conflict");
  assert.equal((await f.store.listVisits())[0].diagnosis, "Edit B diagnosis", "the newer edit is unchanged");
  assert.deepEqual(await terminalsOf(f, id), ["failed"], "a single terminal outcome");
  const again = await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId });
  assert.notEqual(again.status, 200, "a settled proposal cannot be approved again");
  assert.deepEqual(await terminalsOf(f, id), ["failed"], "still a single terminal outcome");
  assert.equal((await f.store.listVisits())[0].diagnosis, "Edit B diagnosis");
});

test("e2e: AC1 with the clock still frozen, an MCP patient proposal with no edit in between is approved over HTTP", async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: FROZEN });
  await f.store.upsertPatient({ id: "p", owner: { phone: "555-0101" } }, { source: "ui" });
  const id = await mcpProposal(f, "upsert_patient", { id: "p", owner: { phone: "555-0111" } });
  assert.equal((await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId })).status, 200);
  assert.equal((await finalStatus(f, id)).status, "approved");
  assert.equal((await f.store.findPatient({ id: "p" })).owner.phone, "555-0111");
  assert.deepEqual(await terminalsOf(f, id), ["approved"]);
});
