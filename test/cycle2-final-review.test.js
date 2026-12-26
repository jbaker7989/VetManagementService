// Independent final cycle-2 Claude verification (#17 lease/claim fixes, base ee43246).
// Defect C2F-17-1: deliveryOutbox.recoverUnknown read EVERY delivery outcome and attempt event in the
// clinic's history on every sweep (server.js runs it every VET_RECOVERY_INTERVAL_MS), with no cap, while
// the recovery contract requires bounded sweeps with eventual progress. The tests below use the real
// SQLite store, real lease transactions, a real spawned server process and real stalled delivery owners;
// only the unit test isolates the sweep logic behind a stub port.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDeliveryOutbox } from "../lib/deliveryOutbox.js";
import { createStore } from "../lib/store.js";
import { createTempStore } from "./helpers/app.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = { patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat", owner: { name: "Ari Example", phone: "555-0100" } }] };
const deliveryActor = { type: "system", id: "delivery", clinicId: null, role: "service" };
const recoveryActor = { type: "system", id: "recovery", clinicId: null, role: "service" };
const byAction = (list, action) => list.filter((event) => event.action === action);
const fresh = (list, action) => byAction(list, action).filter((event) => !event.target.id.startsWith("done-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$)/.test(key)));
const waitFor = async (check, label, tries = 500) => {
  for (let i = 0; i < tries; i++) {
    const value = await check();
    if (value) return value;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${label}`);
};

// Completed delivery history (attempt + delivered outcome per operation), committed in one real
// transaction through the store's public lease-transaction boundary. Shaped exactly like deliver() output.
async function seedCompletedHistory(store, count) {
  await store.leaseTransaction(async (h) => {
    for (let i = 0; i < count; i++) {
      const operationId = `done-${i}`;
      const target = { type: "delivery", id: operationId };
      const intent = await h.append({ action: "delivery.intent", outcome: "success", actor: deliveryActor, target, requestId: operationId,
        scope: { recordIds: ["r-1"], count: 1 }, metadata: { channel: "synthetic", source: "system" } });
      await h.append({ action: "delivery.attempt", outcome: "success", actor: deliveryActor, target, requestId: `${operationId}.a1`,
        causationId: intent.eventId, scope: { recordIds: ["r-1"], count: 1 }, metadata: { channel: "synthetic", attempt: 1, source: "system" } });
      await h.append({ action: "delivery.outcome", outcome: "success", actor: deliveryActor, target, requestId: `${operationId}.a1`,
        causationId: intent.eventId, scope: { recordIds: ["r-1"], count: 1 },
        metadata: { channel: "synthetic", attempt: 1, delivery: "delivered", deliveredCount: 1, failedCount: 0, source: "system" } });
    }
  });
}

// A real delivery owner that claims the attempt and then stalls inside the transport (as a hung or
// killed provider call would): its claim is durable and its lease is never renewed again.
function stalledOwner(store, leaseMs) {
  const release = [];
  const transport = { channel: "synthetic", send: () => new Promise((resolve) => release.push(() => resolve({ duplicate: false }))) };
  const outbox = createDeliveryOutbox({ dataStore: store, actor: deliveryActor, transports: { synthetic: transport }, leaseMs });
  return {
    start: (operationId) => outbox.deliver({ operationId, channel: "synthetic", recipientIds: ["r-1"] }),
    resume: () => { for (const go of release.splice(0)) go(); },
  };
}

// Counts the audit events a sweep reads, through both the store API and lease-transaction handles.
function countingStore(store) {
  const counter = { read: 0, fullScans: 0 };
  const proxy = new Proxy(store, {
    get(target, prop) {
      if (prop === "listAuditEvents") {
        return async (query) => {
          if (!query?.requestId) counter.fullScans += 1;
          const rows = await target.listAuditEvents(query);
          counter.read += rows.length;
          return rows;
        };
      }
      if (prop === "leaseTransaction") {
        return (work) => target.leaseTransaction((h) => work(new Proxy(h, {
          get(handle, key) {
            if (key !== "events") return handle[key];
            return async (query) => { const rows = await handle.events(query); counter.read += rows.length; return rows; };
          },
        })));
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { proxy, counter };
}

test("C2F-17-1 unit: the unknown-outcome sweep is driven by bounded expired-claim pages, never a full-history scan", async () => {
  const expired = Array.from({ length: 7 }, (_, i) => `op-${i}`);
  const recovered = new Set();
  const appended = [];
  const listed = [];
  const handle = (now = 1000) => ({
    now,
    status: () => "expired",
    expired(kind, limit) {
      assert.equal(kind, "delivery");
      const page = expired.filter((key) => !recovered.has(key)).slice(0, limit);
      listed.push(page.length);
      return page;
    },
    recover(kind, key) { if (recovered.has(key)) return false; recovered.add(key); return true; },
    events({ requestId, action }) {
      const [operationId, suffix] = requestId.split(".");
      if (suffix !== "a1") return [];
      const attempt = { action: "delivery.attempt", requestId, target: { type: "delivery", id: operationId }, metadata: { channel: "synthetic", attempt: 1 }, causationId: "c-1" };
      if (action === "delivery.outcome") return appended.filter((event) => event.requestId === requestId);
      return [attempt, ...appended.filter((event) => event.requestId === requestId)];
    },
    append(input) { appended.push(input); return { ...input, eventId: `e-${appended.length}` }; },
  });
  const dataStore = {
    leaseTransaction: async (work) => work(handle()),
    listAuditEvents: () => { throw new Error("a recovery sweep must not page through the whole audit history"); },
  };
  const outbox = createDeliveryOutbox({ dataStore, actor: deliveryActor, transports: {} });
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor, limit: 3, maxPasses: 1 }), 3, "one pass handles at most `limit` claims");
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor, limit: 3, maxPasses: 1 }), 3, "the next sweep continues where the last stopped");
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor, limit: 3, maxPasses: 5 }), 1);
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor, limit: 3, maxPasses: 5 }), 0, "repeated sweeps never duplicate an unknown");
  assert.equal(appended.length, 7);
  assert.ok(appended.every((event) => event.metadata.delivery === "unknown" && event.actor.id === "recovery"));
  assert.ok(listed.every((size) => size <= 3));
  await assert.rejects(outbox.recoverUnknown({ actor: recoveryActor, limit: 0 }), TypeError, "sweep bounds are validated");
  await assert.rejects(outbox.recoverUnknown({ actor: recoveryActor, limit: 100, maxPasses: 1e9 }), TypeError);
});

test("C2F-17-1 integration (real SQLite): a sweep over a large delivery history reads a bounded number of events and still resolves every expired claim across sweeps", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  await seedCompletedHistory(temp.store, 5000);

  // Five real owners claim and stall with a short lease (crash-equivalent); one live owner keeps a long lease.
  const dead = stalledOwner(temp.store, 60);
  const live = stalledOwner(temp.store, 60_000);
  const deadOps = ["crash-0", "crash-1", "crash-2", "crash-3", "crash-4"];
  for (const operationId of deadOps) void dead.start(operationId);
  const liveRun = live.start("live-0");
  await waitFor(async () => fresh(await temp.store.listAuditEvents({ afterSequence: 14000, limit: 5000 }), "delivery.attempt").length === 6, "six claimed attempts");
  await sleep(120); // the short leases expire; the live lease does not

  const { proxy, counter } = countingStore(temp.store);
  const sweeper = createDeliveryOutbox({ dataStore: proxy, actor: deliveryActor, transports: {} });
  const first = await sweeper.recoverUnknown({ actor: recoveryActor, limit: 2, maxPasses: 1 });
  assert.equal(counter.fullScans, 0, "no unbounded scan of the audit history");
  assert.ok(counter.read <= 2 * 250, `one bounded sweep read ${counter.read} events of a ${15000}-event history`);
  assert.equal(first, 2, "a pass handles at most `limit` expired claims");

  const later = [];
  for (let i = 0; i < 4; i++) later.push(await sweeper.recoverUnknown({ actor: recoveryActor, limit: 2, maxPasses: 1 }));
  assert.deepEqual(later, [2, 1, 0, 0], "repeated bounded sweeps make eventual progress and never duplicate");

  const outcomes = fresh(await temp.store.listAuditEvents({ afterSequence: 14000, limit: 5000 }), "delivery.outcome");
  assert.deepEqual(outcomes.map((e) => e.target.id).sort(), deadOps, "every crashed claim is explicit unknown exactly once");
  for (const outcome of outcomes) {
    assert.equal(outcome.metadata.delivery, "unknown");
    assert.deepEqual(outcome.actor, recoveryActor);
  }
  // The live owner was never fenced: it completes and records its own outcome.
  live.resume();
  assert.equal((await liveRun).status, "delivered");
  dead.resume(); // a stalled dead owner that wakes up is fenced and never claims delivery
});

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("C2F-17-1 e2e (spawned server): the periodic recovery sweep resolves expired claims on a large history and leaves another process's live claim alone", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  await seedCompletedHistory(temp.store, 3000);
  const dead = stalledOwner(temp.store, 60);
  const live = stalledOwner(temp.store, 60_000);
  for (const operationId of ["crash-a", "crash-b", "crash-c"]) void dead.start(operationId);
  const liveRun = live.start("live-a");
  await waitFor(async () => fresh(await temp.store.listAuditEvents({ afterSequence: 8000, limit: 5000 }), "delivery.attempt").length === 4, "claimed attempts");

  const port = await freePort();
  const server = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: temp.directory,
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000", VET_RECOVERY_INTERVAL_MS: "100" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stdout.on("data", (chunk) => { output += chunk; });
  server.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => server.once("exit", (code, signal) => resolve({ code, signal })));
  t.after(() => { if (server.exitCode === null) server.kill("SIGKILL"); });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/readyz`).catch(() => null))?.status === 200, "server ready");

  const reader = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  t.after(() => reader.close());
  const outcomes = async () => fresh(await reader.listAuditEvents({ afterSequence: 8000, limit: 5000 }), "delivery.outcome");
  await waitFor(async () => (await outcomes()).length === 3, "unknown outcomes from the periodic sweep");
  await sleep(400); // several more sweeps: nothing is duplicated and the live claim stays untouched
  const swept = await outcomes();
  assert.deepEqual(swept.map((e) => e.target.id).sort(), ["crash-a", "crash-b", "crash-c"]);
  assert.ok(swept.every((e) => e.metadata.delivery === "unknown" && e.actor.id === "recovery"));
  live.resume();
  assert.equal((await liveRun).status, "delivered", "the live owner in another process was never fenced");
  dead.resume();
  server.kill("SIGTERM");
  assert.equal((await exited).code, 0, output);
  assert.doesNotMatch(output, /sweep failed|Synthetic Cat|555-0100/);
});

test("C2F-17-1 regression (real SQLite): an attempt written before leases existed is not swept, reads as unknown, and is recorded unknown by the next deliver before one keyed retry", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const target = { type: "delivery", id: "legacy-1" };
  const intent = await temp.store.appendAuditEvent({ action: "delivery.intent", outcome: "success", actor: deliveryActor, target, requestId: "legacy-1",
    scope: { recordIds: ["r-1", "r-2"], count: 2 }, metadata: { channel: "synthetic", source: "system" } });
  await temp.store.appendAuditEvent({ action: "delivery.attempt", outcome: "success", actor: deliveryActor, target, requestId: "legacy-1.a1",
    causationId: intent.eventId, scope: { recordIds: ["r-1", "r-2"], count: 2 }, metadata: { channel: "synthetic", attempt: 1, source: "system" } });
  const sends = [];
  const outbox = createDeliveryOutbox({ dataStore: temp.store, actor: deliveryActor, transports: { synthetic: { channel: "synthetic", send: async ({ key }) => { sends.push(key); } } } });
  assert.equal(await outbox.recoverUnknown({ actor: recoveryActor }), 0, "no lease row: the bounded sweep does not see it");
  const result = await outbox.deliver({ operationId: "legacy-1", channel: "synthetic", recipientIds: ["r-1", "r-2"] });
  assert.equal(result.status, "delivered");
  assert.deepEqual(sends, ["legacy-1:r-1", "legacy-1:r-2"]);
  const events = (await temp.store.listAuditEvents({ requestId: "legacy-1.a1" })).map((e) => [e.action, e.metadata.delivery ?? null]);
  assert.deepEqual(events, [["delivery.attempt", null], ["delivery.outcome", "unknown"]], "unknown is durable before the retry");
});
