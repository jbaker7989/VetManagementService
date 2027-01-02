// #264 integration: the actual conversation-viewer broken-chain fixture setup with a stalled local OIDC
// dependency. Real SQLite store, real app and provider sockets; Chrome is a sentinel that must never run.
import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { conversationViewerFixture } from "./helpers/conversationViewerFixture.js";
import { call } from "./helpers/audit-history.js";

// Harness limits, kept well above the fixture's own bounds so a harness expiry is never mistaken for a
// fixture failure: setup reaches sign-in within 3 ordinary 10 s phases; cleanup has 7 resources at 5 s.
const WATCHDOG_MS = 30000;
const CLEANUP_WATCHDOG_MS = 40000;
const STALL_MS = 300;
const SLOW_SETUP_MS = 600; // ordinary setup deliberately slower than the stall deadline (models host load)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const slowOrdinarySetup = { beforeStore: () => sleep(SLOW_SETUP_MS), beforeSignIn: () => sleep(SLOW_SETUP_MS) };

// Resolves with the settled outcome, or "pending" when the watchdog fires first.
function settleWithin(promise, ms = WATCHDOG_MS) {
  let timer;
  return Promise.race([
    promise.then((value) => ({ status: "fulfilled", value }), (error) => ({ status: "rejected", error })),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ status: "pending" }), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const refused = (port) => new Promise((resolve) => {
  const socket = connect(port, "127.0.0.1");
  socket.once("connect", () => { socket.destroy(); resolve(false); });
  socket.once("error", (error) => resolve(error.code === "ECONNREFUSED"));
});

// A node:test-shaped lifecycle whose after hooks this test runs and bounds itself.
function lifecycle() {
  const hooks = [];
  const controller = new AbortController();
  const diagnostics = [];
  return {
    t: { after: (hook) => hooks.push(hook), signal: controller.signal, diagnostic: (message) => diagnostics.push(message) },
    diagnostics,
    runAfters: () => settleWithin((async () => { for (const hook of hooks) await hook(); })(), CLEANUP_WATCHDOG_MS),
  };
}

async function sentinelChrome(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-264-chrome-"));
  const marker = path.join(dir, "launched");
  const script = path.join(dir, "chrome.sh");
  await writeFile(script, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
  await chmod(script, 0o755);
  const previous = process.env.QA_CHROME;
  process.env.QA_CHROME = script;
  t.after(() => { if (previous === undefined) delete process.env.QA_CHROME; else process.env.QA_CHROME = previous; });
  return marker;
}

const harnessExpired = (what, ms) => `harness watchdog (${ms} ms) expired before the fixture's bounded ${what} settled; this is a harness limit, not a fixture result`;

test("a stalled sign-in fails at its stall deadline (after slow ordinary setup), cancels the request and releases every fixture resource", { timeout: 90000 }, async (t) => {
  const marker = await sentinelChrome(t);
  const life = lifecycle();
  const outcome = await settleWithin(conversationViewerFixture(life.t, { broken: true, harness: "", stall: "sign-in", stallMs: STALL_MS, testHooks: slowOrdinarySetup }));
  // Cancellation, not cleanup, must release the stalled request: observe it before any after hook runs.
  const held = outcome.error?.fixture?.resources.heldRequests ?? [];
  for (let waited = 0; held.length && !held[0].closed && waited < 2000; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
  const closedBeforeCleanup = held.map(({ closed }) => closed);
  const cleanup = await life.runAfters();
  assert.notEqual(outcome.status, "pending", harnessExpired("setup", WATCHDOG_MS));
  assert.equal(outcome.status, "rejected");
  const { error } = outcome;
  assert.equal(error.code, "FIXTURE_PHASE_TIMEOUT");
  assert.match(error.message, /conversation-viewer fixture phase "sign-in" did not settle within 300 ms of reaching its stalled step/);
  assert.match(error.message, /step: GET \/authorize/);
  assert.match(error.message, /completed: store \d+ ms, oidc-provider \d+ ms, app-server \d+ ms/);
  assert.ok(error.fixture.phases[0].ms >= SLOW_SETUP_MS, "the slow ordinary store phase kept its normal deadline");
  assert.doesNotMatch(error.message, /state=|code_challenge|__Host-vet/);

  const { resources } = error.fixture;
  assert.equal(resources.heldRequests.length, 1, "the provider received the stalled /authorize");
  assert.deepEqual(closedBeforeCleanup, [true], "the cancelled request's socket was released before cleanup");
  assert.notEqual(cleanup.status, "pending", harnessExpired("cleanup", CLEANUP_WATCHDOG_MS));
  assert.equal(cleanup.status, "fulfilled", `cleanup failed: ${cleanup.error?.message}`);
  assert.deepEqual(error.fixture.cleanup.map(({ outcome: result }) => result).filter((result) => result !== "released"), []);
  for (const [name, port] of Object.entries(resources.ports)) assert.equal(await refused(port), true, `${name} port ${port} is closed`);
  for (const directory of resources.directories) assert.equal(existsSync(directory), false, `${directory} was removed`);
  assert.equal(existsSync(marker), false, "Chrome was never launched");
});

test("a stalled store close is bounded, reported, and does not keep servers or directories alive", { timeout: 90000 }, async (t) => {
  await sentinelChrome(t);
  const life = lifecycle();
  let storeCloseStalled = false;
  const outcome = await settleWithin(conversationViewerFixture(life.t, {
    broken: true, harness: "", stall: "sign-in", stallMs: STALL_MS, cleanupMsFor: { store: 200 },
    testHooks: { ...slowOrdinarySetup, afterStore(temp) { storeCloseStalled = true; temp.store.close = () => new Promise(() => {}); } },
  }));
  const cleanup = await life.runAfters();
  assert.notEqual(outcome.status, "pending", harnessExpired("setup", WATCHDOG_MS));
  assert.equal(outcome.error?.code, "FIXTURE_PHASE_TIMEOUT", `setup should end at the sign-in stall: ${outcome.error?.message}`);
  assert.equal(storeCloseStalled, true, "the controlled store-close stall was installed");
  assert.notEqual(cleanup.status, "pending", harnessExpired("cleanup", CLEANUP_WATCHDOG_MS));
  assert.equal(cleanup.status, "rejected", "the stalled store close is reported as a cleanup failure");
  assert.equal(cleanup.error.code, "FIXTURE_CLEANUP_INCOMPLETE");
  assert.equal(cleanup.error.message, "conversation-viewer fixture cleanup incomplete: store stalled after 200 ms", "only the controlled resource is reported");
  const { resources } = outcome.error.fixture;
  for (const [name, port] of Object.entries(resources.ports)) assert.equal(await refused(port), true, `${name} port ${port} is closed`);
  for (const directory of resources.directories) assert.equal(existsSync(directory), false, `${directory} was removed`);
});

test("call() rejects when a response is truncated and its socket closes, instead of waiting forever", { timeout: 30000 }, async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain", "content-length": "40" });
    res.write("half");
    setImmediate(() => res.destroy());
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const outcome = await settleWithin(call(`http://127.0.0.1:${server.address().port}`, "/authorize?state=s3cret"), 2000);
  assert.equal(outcome.status, "rejected", `call() did not settle within 2000 ms (status ${outcome.status})`);
  assert.equal(outcome.error.code, "FIXTURE_RESPONSE_INCOMPLETE");
  assert.match(outcome.error.message, /response closed before completion \(4 of 40 bytes\) for GET \/authorize$/);
});

test("a truncated /authorize fails the sign-in phase by the response error, not a deadline, and releases every resource", { timeout: 90000 }, async (t) => {
  const marker = await sentinelChrome(t);
  const life = lifecycle();
  const outcome = await settleWithin(conversationViewerFixture(life.t, { broken: true, harness: "", stall: "sign-in-truncated" }));
  const cleanup = await life.runAfters();
  assert.notEqual(outcome.status, "pending", harnessExpired("setup", WATCHDOG_MS));
  assert.equal(outcome.error?.code, "FIXTURE_PHASE_FAILED", "the response error (not FIXTURE_PHASE_TIMEOUT) ended sign-in");
  assert.match(outcome.error.message, /conversation-viewer fixture phase "sign-in" failed after \d+ ms: response closed before completion \(4 of 40 bytes\) for GET \/authorize \(step: GET \/authorize\); completed: store \d+ ms, oidc-provider \d+ ms, app-server \d+ ms/);
  assert.notEqual(cleanup.status, "pending", harnessExpired("cleanup", CLEANUP_WATCHDOG_MS));
  assert.equal(cleanup.status, "fulfilled", `cleanup failed: ${cleanup.error?.message}`);
  const { resources } = outcome.error.fixture;
  for (const [name, port] of Object.entries(resources.ports)) assert.equal(await refused(port), true, `${name} port ${port} is closed`);
  for (const directory of resources.directories) assert.equal(existsSync(directory), false, `${directory} was removed`);
  assert.equal(existsSync(marker), false, "Chrome was never launched");
});
