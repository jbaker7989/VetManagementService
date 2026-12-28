import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as shutdown from "../lib/shutdown.js";

test("HA-05 AC1/AC2: SIGTERM flips readiness, refuses new work, and waits for the active stream", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const order = [];
  const server = new EventEmitter();
  server.close = () => { order.push("close"); queueMicrotask(() => server.emit("close")); };
  server.closeIdleConnections = () => {};
  server.closeAllConnections = () => order.push("force close");
  const drain = shutdown.createRequestDrain();
  const existing = new EventEmitter();
  drain.track(existing);
  t.after(() => {
    for (const signal of ["SIGINT", "SIGTERM"]) {
      for (const listener of process.listeners(signal)) {
        if (!baseline[signal].includes(listener)) process.removeListener(signal, listener);
      }
    }
  });
  const baseline = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
  let finish;
  const exited = new Promise((resolve) => { finish = resolve; });
  shutdown.installShutdown(server, {
    drain, drainMs: 500, timeoutMs: 1000,
    onDrain: () => { assert.equal(drain.isDraining(), true); order.push("unready"); },
    snapshot: async () => order.push("release"),
    exit: (code) => { order.push(`exit:${code}`); finish(); },
  });
  process.emit("SIGTERM");
  assert.deepEqual(order, ["unready"]);
  assert.equal(drain.isDraining(), true);
  t.mock.timers.tick(499);
  assert.deepEqual(order, ["unready"]);
  existing.emit("finish");
  existing.emit("close");
  await exited;
  assert.deepEqual(order, ["unready", "close", "release", "exit:0"]);
});

test("HA-05 AC2: the drain deadline closes an unfinished response and gives cleanup its own deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const drain = shutdown.createRequestDrain();
  drain.track(new EventEmitter());
  const calls = [];
  const server = new EventEmitter();
  server.close = () => { calls.push("close"); queueMicrotask(() => server.emit("close")); };
  server.closeIdleConnections = () => {};
  server.closeAllConnections = () => calls.push("force close");
  const before = new Map(["SIGTERM", "SIGINT"].map((signal) => [signal, process.listeners(signal)]));
  t.after(() => {
    for (const [signal, listeners] of before) {
      for (const listener of process.listeners(signal)) if (!listeners.includes(listener)) process.removeListener(signal, listener);
    }
  });
  let finish;
  const exited = new Promise((resolve) => { finish = resolve; });
  shutdown.installShutdown(server, {
    drain, drainMs: 250, timeoutMs: 100,
    snapshot: async () => calls.push("release"),
    exit: finish,
  });
  process.emit("SIGTERM");
  t.mock.timers.tick(249);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.equal(await exited, 0);
  assert.deepEqual(calls, ["close", "force close", "release"]);
});

test("HA-05 AC2/AC3: a failed replacement stays detached and the next replica is untouched", async () => {
  const { rollReplicas } = await import("../scripts/rolling-deploy.js");
  const events = [];
  const record = (event) => async (replica) => events.push(`${event} ${replica}`);
  const operations = {
    ensureSurvivor: record("survivor"), detach: record("detach"), stop: record("stop"), start: record("start"),
    admit: async (replica) => { throw new Error(`${replica} did not become ready`); },
  };
  await assert.rejects(rollReplicas(["app1", "app2"], operations), /app1 did not become ready/);
  assert.deepEqual(events, ["survivor app1", "detach app1", "stop app1", "start app1"]);
});

test("HA-05 AC3: the runbook lists the commands exercised by the rollout rehearsal", async () => {
  const runbook = await readFile(new URL("../docs/devops/production-runbook.md", import.meta.url), "utf8");
  const section = runbook.match(/^## Rolling deploys for replicas[^]*?(?=^## |$(?![^]))/m)?.[0] ?? "";
  for (const command of [
    'rolling-deploy.js roll "$NEXT_TAG"', 'rolling-deploy.js add app3',
    'rolling-deploy.js drain app3', 'rolling-deploy.js rollback "$PREVIOUS_TAG"',
  ]) assert.ok(section.includes(command), command);
  assert.match(section, /consistent hash/i);
  assert.match(section, /503/);
});
