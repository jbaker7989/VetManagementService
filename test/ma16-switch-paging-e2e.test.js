// #261 end-to-end: an admin switches an agent through the HTTP API while its open jobs span several authority pages
// (the seam caps a page at one row); every job is held, then cancelled, and the worker never runs one.
import test from "node:test";
import assert from "node:assert/strict";
import { switchClinic, until } from "./helpers/agentSwitches.js";
import { clampStatePages } from "./helpers/statePageClamp.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";

test("#261 end-to-end: PUT /api/agents/:id holds and cancels every open job when they span several pages", async (t) => {
  const f = await switchClinic(t, { http: true });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  for (const id of ["visit-summary", "bill-draft"]) assert.equal((await admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
  await f.save({ id: "v-1", status: "closed" });
  await f.save({ id: "v-2", status: "closed" });
  clampStatePages(f.store.authority, 1, { methods: ["write"] }); // the switch transaction; the run listing reads normally
  const statuses = async (agentId = "visit-summary") => {
    const responses = await Promise.all(["v-1", "v-2"].map((id) => desk.send("GET", `/api/visits/${id}/agent-runs`)));
    assert.deepEqual(responses.map((response) => response.status), [200, 200]);
    return responses.flatMap((response) => response.body).filter((r) => r.agentId === agentId).map((r) => r.status);
  };
  assert.deepEqual(await statuses(), ["queued", "queued"]);
  const paused = await admin.send("PUT", "/api/agents/visit-summary", { state: "paused", reason: "incident" });
  assert.deepEqual([paused.status, paused.body.previousState, paused.body.state], [200, "on", "paused"]);
  assert.deepEqual(await statuses(), ["held", "held"]);
  const off = await admin.send("PUT", "/api/agents/visit-summary", { state: "off", reason: "incident" });
  assert.deepEqual([off.status, off.body.previousState, off.body.state], [200, "paused", "off"]);
  assert.deepEqual(await statuses(), ["skipped", "skipped"]);
  const worker = f.startWorker();
  await until(async () => (await statuses("bill-draft")).filter((status) => status === "drafted").length === 2);
  await worker.stop();
  assert.deepEqual(f.calls, ["bill-draft", "bill-draft"], "only the agent that is on ran");
  assert.deepEqual(await statuses(), ["skipped", "skipped"]);
  assert.equal((await f.store.listAuditEvents({ action: WORKFLOW_ACTIONS.runStart })).length, 2, "only the enabled agent started runs");
  const counts = (await f.switchEvents()).slice(-2).map((e) => [e.metadata.agentState, e.metadata.count]);
  assert.deepEqual(counts, [["paused", 2], ["off", 2]]);
});
