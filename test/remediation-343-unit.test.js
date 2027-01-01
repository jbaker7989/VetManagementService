import assert from "node:assert/strict";
import test from "node:test";
import { claimJob } from "../lib/agents/jobs.js";
import { createStore } from "../lib/store.js";

test("#343 unit AC1/AC5: Pause uses the writer's activation decision before any switch, queue or audit write", async () => {
  const tx = {
    async getMeta() { return "on"; },
    async agentHopWritesReady() { return false; },
    async setMeta() { assert.fail("a denied pause must not change the switch"); },
    async listState() { assert.fail("a denied pause must not scan the queue"); },
    async insertEvent() { assert.fail("a denied pause must not append a success event"); },
  };
  const store = createStore({
    patientsPath: "patients.json", visitsPath: "visits.json",
    authority: {
      ready() {},
      close() {},
      read() { assert.fail("the switch must check activation inside its writer"); },
      probeWrite() { assert.fail("a switch does not probe storage"); },
      acquireLock() { assert.fail("a switch uses the authority writer"); },
      async agentHopWritesReady() { return true; },
      async write(work) { return work(tx); },
    },
  });

  assert.equal(await store.agentPauseAvailable(), true, "a client hint cannot authorize a switch transaction");
  await assert.rejects(store.setAgentState("visit-summary", "paused", {
    actor: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" }, reason: "testing",
  }), { code: "AGENT_PAUSE_ROLLOUT_PENDING", status: 409 });
});

test("#343 unit AC5: a bridge-compatible claim distinguishes held work from an expired running lease", () => {
  const at = 1000;
  const job = { leaseUntil: at, attempts: 1 };
  assert.equal(claimJob({ ...job, status: "held", heldFrom: "queued" }, at, 100), null);
  assert.equal(claimJob({ ...job, status: "running", leaseUntil: at + 1 }, at, 100), null);
  const recovered = claimJob({ ...job, status: "running" }, at, 100);
  assert.deepEqual([recovered.attempts, recovered.leaseUntil, recovered.owedAudit.reason], [2, 1100, "lease_expired"]);
});
