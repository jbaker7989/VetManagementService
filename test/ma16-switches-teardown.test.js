// #58 validator finding: the MA-16 fixture removed the clinic's temp directory while a background agent worker was
// still writing to it (ENOTEMPTY in test/ma16-switches-e2e.test.js). The fixture now owns every producer it starts and
// its teardown stops and awaits them before anything is closed or deleted. Deterministic: the model call is held open
// on a gate, released only as teardown begins, so the worker is mid-job exactly when cleanup starts.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { switchClinic, ANSWERS } from "./helpers/agentSwitches.js";

test("MA-16 fixture teardown: a worker mid-job is stopped and awaited before the store is closed and its directory removed", async () => {
  const hooks = [];
  const fakeT = { after: (fn) => hooks.push(fn) };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const inModel = new Promise((resolve) => { entered = resolve; });
  const order = [];
  const f = await switchClinic(fakeT, { runModel: async (agentId) => { entered(); await gate; order.push("model-returned"); return JSON.stringify(ANSWERS[agentId]); } });
  const close = f.store.close.bind(f.store);
  f.store.close = async () => { order.push("store-closed"); return close(); };
  const diagnostics = [];
  const worker = f.startWorker({ intervalMs: 5, diagnostics: (line) => diagnostics.push(line) });
  const stop = worker.stop.bind(worker);
  worker.stop = async () => { const done = stop(); release(); await done; order.push("worker-stopped"); };

  await f.set("visit-summary", "on");
  await f.save({ id: "v-1", status: "closed" });
  await inModel; // the worker is inside its job, holding a claim and about to write the draft

  for (const hook of hooks) await hook();

  assert.deepEqual(order, ["model-returned", "worker-stopped", "store-closed"], "every producer finished before the store closed");
  assert.equal(existsSync(f.directory), false, "the directory is removed and stays removed");
  assert.deepEqual(diagnostics, [], "the in-flight job finished without a storage error");
});
