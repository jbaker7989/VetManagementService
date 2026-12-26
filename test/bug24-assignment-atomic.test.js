// #24 Atomic multiprocess check-in assignment (cycle 3).
// Unit: the pure open-visit decision rule. Integration: real separate Node processes on one real SQLite volume,
// the real store transaction and a real SQLite trigger for an audit outage. E2E: two spawned `node server.js`
// processes sharing one volume, driven over real HTTP, then a restart that reopens the authority.
// Only a test-only scheduling barrier (see helpers/assignment-race-child.js) is injected; the datastore,
// its transactions and HTTP are never mocked. All data is synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { assignVeterinarian } from "../lib/assignment.js";
import { createStore } from "../lib/store.js";
import { createVeterinarianRoster } from "../lib/veterinarians.js";
import { browserFetch, createTempStore } from "./helpers/app.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHILD = path.join(ROOT, "test/helpers/assignment-race-child.js");
const VETS = [{ id: "vet-a", name: "Dr. A Example" }, { id: "vet-b", name: "Dr. B Example" }];
const patient = (n) => ({ id: `p-${String(n).padStart(4, "0")}`, name: `Synthetic Pet ${n}`, species: "cat", owner: { name: "Ari Example", phone: "555-0100" } });
const visit = (over) => ({ id: "v-0001", patientId: "p-0001", status: "checked-in", reasonForVisit: "Limp", assignedVeterinarian: null, ...over });
const staff = (id) => ({ type: "staff", id, clinicId: null, role: "staff" });
const openVisitsOf = (visits, patientId) => visits.filter((v) => v.patientId === patientId && v.status !== "closed");

async function volume(t, seed) {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const rosterPath = path.join(temp.directory, "veterinarians.json");
  await writeFile(rosterPath, JSON.stringify(VETS));
  const syncDir = await mkdtemp(path.join(os.tmpdir(), "vet-bug24-sync-"));
  t.after(() => rm(syncDir, { recursive: true, force: true }));
  // The parent's store opened (and imported) the authority already; close it so children own the file.
  await temp.store.close();
  return { ...temp, dataDir: path.dirname(temp.patientsPath), rosterPath, syncDir, reopen: () => createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath }) };
}

function child(vol, name, peer, args) {
  const proc = spawn(process.execPath, [CHILD, vol.dataDir, vol.syncDir, name, peer, JSON.stringify({ rosterPath: vol.rosterPath, ...args })], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  proc.stdout.on("data", (chunk) => { stdout += chunk; });
  proc.stderr.on("data", (chunk) => { stderr += chunk; });
  const lines = () => stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return {
    armed: async () => { while (!stdout.includes("armed")) { if (proc.exitCode !== null) throw new Error(stderr); await new Promise((r) => setTimeout(r, 5)); } },
    done: once(proc, "exit").then(() => { if (stderr.trim()) throw new Error(stderr); return lines().at(-1); }),
  };
}

async function race(vol, specs) {
  const children = specs.map(([name, peer, args]) => child(vol, name, peer, args));
  await Promise.all(children.map((c) => c.armed()));
  await writeFile(path.join(vol.syncDir, "go"), "1");
  return Promise.all(children.map((c) => c.done));
}

// ------------------------------------------------------------------------------------------------ unit
test("#24 unit: decideAssignment selects the latest non-closed visit, clears it, and rejects a clear or a reasonless check-in without one", async () => {
  const { decideAssignment, findOpenVisit } = await import("../lib/assignmentDecision.js");
  const visits = [visit({ id: "v-0001", status: "in-treatment" }), visit({ id: "v-0002" }), visit({ id: "v-0003", status: "closed" }), visit({ id: "v-0004", patientId: "p-0002" })];
  assert.equal(findOpenVisit(visits, "p-0001").id, "v-0002", "latest non-closed for THIS patient");
  assert.equal(findOpenVisit(visits, "p-0009"), null);

  assert.deepEqual(decideAssignment({ visits, patientId: "p-0001", veterinarianId: "vet-a", assignedVeterinarian: "Dr. A Example" }),
    { kind: "update", visitId: "v-0002", fields: { id: "v-0002", assignedVeterinarian: "Dr. A Example" } });
  assert.deepEqual(decideAssignment({ visits, patientId: "p-0001", veterinarianId: null, assignedVeterinarian: null, reasonForVisit: "ignored" }),
    { kind: "update", visitId: "v-0002", fields: { id: "v-0002", assignedVeterinarian: null } }, "null clears the open visit");

  const closedOnly = [visit({ status: "closed" })];
  assert.deepEqual(decideAssignment({ visits: closedOnly, patientId: "p-0001", veterinarianId: null, assignedVeterinarian: null }),
    { kind: "reject", status: 400, message: "No open visit to clear the veterinarian from" });
  for (const reasonForVisit of [undefined, null, "", "   "]) {
    assert.deepEqual(decideAssignment({ visits: closedOnly, patientId: "p-0001", veterinarianId: "vet-a", assignedVeterinarian: "Dr. A Example", reasonForVisit }),
      { kind: "reject", status: 400, message: "reasonForVisit is required to check in a pet with no open visit" }, String(reasonForVisit));
  }
  assert.deepEqual(decideAssignment({ visits: [], patientId: "p-0001", veterinarianId: "vet-b", assignedVeterinarian: "Dr. B Example", reasonForVisit: "Itchy ear" }),
    { kind: "create", fields: { patientId: "p-0001", reasonForVisit: "Itchy ear", assignedVeterinarian: "Dr. B Example" } });
  assert.equal(Object.isFrozen(visits), false, "the helper does not need or mutate its input");
  assert.equal(visits.length, 4);
});

// ----------------------------------------------------------------------- integration: real processes + SQLite
test("#24 integration (two real processes, real SQLite): simultaneous check-ins that both start before any visit exists commit ONE open visit", async (t) => {
  const vol = await volume(t, { patients: [patient(1)] });
  const results = await race(vol, [
    ["a", "b", { patientId: "p-0001", input: { veterinarianId: "vet-a", reasonForVisit: "Limp" } }],
    ["b", "a", { patientId: "p-0001", input: { veterinarianId: "vet-b", reasonForVisit: "Limp" } }],
  ]);
  for (const result of results) assert.equal(result.error, undefined, JSON.stringify(result));
  assert.ok(results.every((r) => r.barrierHits === 1), "each process really read visits once before deciding");
  const store = vol.reopen();
  t.after(() => store.close());
  const visits = await store.listVisits();
  assert.deepEqual(openVisitsOf(visits, "p-0001").map((v) => v.id), ["v-0001"], `expected one open visit, got ${JSON.stringify(visits.map((v) => v.id))}`);
  assert.deepEqual(results.map((r) => r.record.id), ["v-0001", "v-0001"], "both responses name the single committed visit");
  const events = (await store.listAuditEvents()).filter((e) => e.target.type === "visit");
  assert.deepEqual(events.map((e) => e.action), ["visit.create", "visit.update"], "one create then one update, each with its own event");
  assert.deepEqual(events.map((e) => e.actor.id).sort(), ["staff-a", "staff-b"], "each event carries its own trusted principal");
  assert.equal(new Set(events.map((e) => e.requestId)).size, 2);
  const later = results.find((r) => events.at(-1).actor.id === `staff-${r.name}`);
  assert.equal(visits[0].assignedVeterinarian, later.record.assignedVeterinarian, "the later commit's vet is stored");
});

test("#24 integration (real processes, real SQLite): a close racing an assignment is linearized and the response is the committed visit", async (t) => {
  const vol = await volume(t, { patients: [patient(1)], visits: [visit()] });
  const [assigned, closed] = await race(vol, [
    ["assign", "close", { patientId: "p-0001", input: { veterinarianId: "vet-a", reasonForVisit: "Recheck" } }],
    ["close", "assign", { mode: "close", visitId: "v-0001" }],
  ]);
  assert.equal(assigned.error, undefined, JSON.stringify(assigned));
  assert.equal(closed.error, undefined, JSON.stringify(closed));
  const store = vol.reopen();
  t.after(() => store.close());
  const visits = await store.listVisits();
  const events = (await store.listAuditEvents()).filter((e) => e.target.type === "visit");
  const assignEvent = events.find((e) => e.actor.id === "staff-assign");
  const closeEvent = events.find((e) => e.actor.id === "staff-close");
  if (assignEvent.target.id === "v-0001") {
    assert.ok(assignEvent.sequence < closeEvent.sequence, "an assignment to v-0001 must commit while v-0001 is still open, never onto a closed visit");
    assert.equal(assigned.record.status, "checked-in");
  } else {
    assert.ok(closeEvent.sequence < assignEvent.sequence);
    assert.equal(assignEvent.action, "visit.create", "after the close the assignment checks the pet in on a new visit");
  }
  const stored = visits.find((v) => v.id === assigned.record.id);
  assert.equal(stored.assignedVeterinarian, "Dr. A Example");
  assert.ok(openVisitsOf(visits, "p-0001").length <= 1);
});

test("#24 integration (real SQLite): same request ID retry replays without a second event; a changed operation or principal is 409", async (t) => {
  const temp = await createTempStore({ patients: [patient(1)] });
  t.after(() => temp.close());
  const input = { patientId: "p-0001", veterinarianId: "vet-a", assignedVeterinarian: "Dr. A Example", reasonForVisit: "Limp" };
  const ctx = { source: "ui", actor: staff("staff-1"), requestId: "req-bug24-1" };
  const first = await temp.store.assignOpenVisit(input, ctx);
  assert.equal(first.replayed, false);
  assert.equal(first.event.action, "visit.create");
  assert.equal(first.event.requestId, "req-bug24-1");
  assert.equal(first.event.actor.id, "staff-1");
  const retry = await temp.store.assignOpenVisit(input, ctx);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.record, first.record);
  assert.equal(retry.event.eventId, first.event.eventId);
  await assert.rejects(temp.store.assignOpenVisit({ ...input, veterinarianId: "vet-b", assignedVeterinarian: "Dr. B Example" }, ctx), { code: "REQUEST_CONFLICT", status: 409 });
  await assert.rejects(temp.store.assignOpenVisit(input, { ...ctx, actor: staff("staff-2") }), { code: "REQUEST_CONFLICT", status: 409 });
  // A different legitimate request updates the same single open visit with its own event.
  const other = await temp.store.assignOpenVisit({ ...input, veterinarianId: null, assignedVeterinarian: null }, { source: "ui", actor: staff("staff-2"), requestId: "req-bug24-2" });
  assert.equal(other.record.id, first.record.id);
  assert.equal(other.event.action, "visit.update");
  const events = await temp.store.listAuditEvents();
  assert.deepEqual(events.filter((e) => e.target.type === "visit").map((e) => [e.action, e.requestId]), [["visit.create", "req-bug24-1"], ["visit.update", "req-bug24-2"]]);
  assert.equal((await temp.store.listVisits()).length, 1);
  // Validation and existence are decided in the transaction and change nothing.
  await assert.rejects(temp.store.assignOpenVisit({ ...input, patientId: "p-9999" }, { source: "ui" }), { status: 404, message: "Patient not found" });
  await temp.store.upsertVisit({ id: first.record.id, status: "closed" }, { source: "ui" });
  await assert.rejects(temp.store.assignOpenVisit({ ...input, veterinarianId: null, assignedVeterinarian: null }, { source: "ui" }), { status: 400, message: "No open visit to clear the veterinarian from" });
  await assert.rejects(temp.store.assignOpenVisit({ ...input, reasonForVisit: "  " }, { source: "ui" }), { status: 400, message: /reasonForVisit is required/ });
  assert.equal((await temp.store.listVisits()).length, 1);
  assert.equal((await temp.store.listAuditEvents()).length, events.length + 1, "only the close added an event");
});

test("#24 integration (real SQLite trigger): an audit outage rolls the whole assignment back and the keyed retry commits exactly once", async (t) => {
  const temp = await createTempStore({ patients: [patient(1)] });
  t.after(() => temp.close());
  const roster = createVeterinarianRoster({ path: path.join(temp.directory, "veterinarians.json") });
  await writeFile(path.join(temp.directory, "veterinarians.json"), JSON.stringify(VETS));
  await temp.store.listPatients(); // authority open
  const db = new DatabaseSync(path.join(path.dirname(temp.patientsPath), "vetscribe.sqlite"));
  t.after(() => db.close());
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("CREATE TRIGGER bug24_audit_outage BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'synthetic audit outage'); END;");
  const args = { dataStore: temp.store, roster, patientId: "p-0001", input: { veterinarianId: "vet-a", reasonForVisit: "Limp" }, context: { source: "ui", actor: staff("staff-1"), requestId: "req-bug24-outage" } };
  await assert.rejects(assignVeterinarian(args), { code: "STORAGE_WRITE_FAILED", status: 503 });
  assert.deepEqual(await temp.store.listVisits(), [], "no visit without its audit event");
  db.exec("DROP TRIGGER bug24_audit_outage");
  const committed = await assignVeterinarian(args);
  const replayed = await assignVeterinarian(args);
  assert.deepEqual(replayed, committed);
  assert.equal((await temp.store.listVisits()).length, 1);
  const events = (await temp.store.listAuditEvents({ requestId: "req-bug24-outage" }));
  assert.deepEqual(events.map((e) => e.action), ["visit.create"]);
});

// -------------------------------------------------------------- e2e: two spawned node server.js, one volume
async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startServer(dataDir) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout.on("data", (chunk) => { output += chunk; });
  proc.stderr.on("data", (chunk) => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    proc.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    proc.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  const url = `http://127.0.0.1:${port}`;
  return {
    fetch: browserFetch(url),
    output: () => output,
    async stop() {
      if (proc.exitCode !== null) return { code: proc.exitCode };
      const exited = once(proc, "exit");
      proc.kill("SIGTERM");
      const [code] = await exited;
      return { code };
    },
    kill: () => { if (proc.exitCode === null) proc.kill("SIGKILL"); },
  };
}

const post = (server, patientId, body) => server.fetch(`/api/patients/${patientId}/assign-veterinarian`, {
  method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body),
});

test("#24 e2e (two spawned node server.js on one volume): concurrent HTTP check-ins leave one open visit per patient, consistent responses and durable events after restart", async (t) => {
  const PATIENTS = 16;
  const temp = await createTempStore({ patients: Array.from({ length: PATIENTS }, (_, i) => patient(i + 1)) });
  await temp.store.close();
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const [a, b] = await Promise.all([startServer(dataDir), startServer(dataDir)]);
  t.after(() => { a.kill(); b.kill(); });

  // Roster: the server's default agent-home roster (vet-001 / vet-002 are synthetic sample names).
  const ids = Array.from({ length: PATIENTS }, (_, i) => patient(i + 1).id);
  const responses = await Promise.all(ids.flatMap((id) => [
    post(a, id, { veterinarianId: "vet-001", reasonForVisit: "Synthetic check-in" }),
    post(b, id, { veterinarianId: "vet-002", reasonForVisit: "Synthetic check-in" }),
  ]));
  const bodies = await Promise.all(responses.map(async (r) => ({ status: r.status, body: await r.json() })));
  for (const { status, body } of bodies) assert.equal(status, 200, JSON.stringify(body));
  for (let i = 0; i < PATIENTS; i++) {
    const [fromA, fromB] = [bodies[2 * i].body, bodies[2 * i + 1].body];
    assert.equal(fromA.id, fromB.id, `${ids[i]}: both servers answered with the same single visit`);
    assert.equal(fromA.patientId, ids[i]);
  }
  // Clear and invalid requests keep their normal HTTP behavior on the shared volume.
  assert.equal((await post(a, "p-9999", { veterinarianId: "vet-001", reasonForVisit: "x" })).status, 404);
  assert.equal((await post(b, ids[0], { veterinarianId: "vet-nope" })).status, 400);
  const cleared = await post(b, ids[0], { veterinarianId: null });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).assignedVeterinarian, null);

  assert.equal((await a.stop()).code, 0, a.output());
  assert.equal((await b.stop()).code, 0, b.output());
  assert.doesNotMatch(a.output() + b.output(), /Synthetic Pet|555-0100|Ari Example/, "process output leaks no stored values");

  // Restart: a fresh server over the same volume serves the committed state.
  const restarted = await startServer(dataDir);
  t.after(() => restarted.kill());
  const visits = await (await restarted.fetch("/api/visits")).json();
  for (const id of ids) assert.equal(openVisitsOf(visits, id).length, 1, `${id}: exactly one open visit after restart`);
  assert.equal(visits.length, PATIENTS, `no duplicate visits: ${visits.length}`);
  assert.equal(visits.find((v) => v.patientId === ids[0]).assignedVeterinarian, null, "the clear persisted");
  assert.equal((await restarted.stop()).code, 0);

  const store = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  t.after(() => store.close());
  const events = (await store.listAuditEvents({ limit: 10000 })).filter((e) => ["visit.create", "visit.update"].includes(e.action));
  for (const visitRecord of visits) {
    const own = events.filter((e) => e.target.id === visitRecord.id);
    assert.deepEqual(own.map((e) => e.action).slice(0, 2), ["visit.create", "visit.update"], `${visitRecord.id}: durable create + update evidence`);
  }
  assert.equal(events.filter((e) => e.action === "visit.create").length, PATIENTS);
  assert.equal(events.length, 2 * PATIENTS + 1, "one event per committed assignment (plus the clear)");
  assert.equal(new Set(events.map((e) => e.requestId)).size, events.length, "each committed request has its own request ID");
  assert.ok(events.every((e) => e.actor.type === "anonymous" && e.clinicId === null && e.metadata.source === "ui"), "trusted local principal and unbound clinic");
});
