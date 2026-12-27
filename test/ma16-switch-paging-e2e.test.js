// #261 end-to-end: an admin switches an agent through the HTTP API while its open jobs span several authority pages
// (the seam caps a page at one row); every job is held, then cancelled, and the worker never runs one.
import test from "node:test";
import assert from "node:assert/strict";
import { switchClinic } from "./helpers/agentSwitches.js";
import { clampStatePages } from "./helpers/statePageClamp.js";

test("#261 end-to-end: PUT /api/agents/:id holds and cancels every open job when they span several pages", async (t) => {
  const f = await switchClinic(t, { http: true });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  for (const id of ["visit-summary", "bill-draft"]) assert.equal((await admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
  await f.save({ id: "v-1", status: "closed" });
  await f.save({ id: "v-2", status: "closed" });
  clampStatePages(f.store.authority, 1, { methods: ["write"] }); // the switch transaction; the run listing reads normally
  const summary = async () => {
    const runs = [...(await desk.send("GET", "/api/visits/v-1/agent-runs")).body, ...(await desk.send("GET", "/api/visits/v-2/agent-runs")).body];
    return runs.filter((r) => r.agentId === "visit-summary").map((r) => r.status);
  };
  assert.deepEqual(await summary(), ["queued", "queued"]);
  assert.equal((await admin.send("PUT", "/api/agents/visit-summary", { state: "paused", reason: "incident" })).status, 200);
  assert.deepEqual(await summary(), ["held", "held"]);
  assert.equal((await admin.send("PUT", "/api/agents/visit-summary", { state: "off", reason: "incident" })).status, 200);
  assert.deepEqual(await summary(), ["skipped", "skipped"]);
  await f.drain();
  assert.deepEqual(f.calls, ["bill-draft", "bill-draft"], "only the agent that is on ran");
  const counts = (await f.switchEvents()).slice(-2).map((e) => [e.metadata.agentState, e.metadata.count]);
  assert.deepEqual(counts, [["paused", 2], ["off", 2]]);
});
