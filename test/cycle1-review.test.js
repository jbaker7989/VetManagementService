// Independent cycle 1 review (#15/#16/#23): adversarial checks through REAL boundaries only.
// Every test here uses the real createStore SQLite authority, real HTTP (createApp on a socket)
// and, where noted, real separate Node processes. All data and credentials are synthetic.
// See docs/product/02-planning-and-alignment/cycle-1-claude-review.md for the AC mapping.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createStore } from "../lib/store.js";
import { startTestApp } from "./helpers/app.js";
import { isPending, waitForLine } from "./helpers/child-signal.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "helpers", "review-child.js");
const ROOT = path.join(HERE, "..");

const OWNER = { name: "Synthetic Reviewer Owner", phone: "555-019-7777", email: "review-owner@example.test", address: "7 Synthetic Review Lane" };
const patients = [
  { id: "p-0001", name: "Review Cat", species: "cat", owner: OWNER },
  { id: "p-0002", name: "Review Dog", species: "dog", owner: { name: "Second Synthetic Owner", phone: "555-019-8888", email: "second@example.test", address: null } },
];
const visits = [{ id: "v-0001", patientId: "p-0001", reasonForVisit: "synthetic limp review", status: "checked-in", treatmentLog: [], medications: [], costs: [], totalCost: 0 }];

const reopen = (temp) => createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
async function durableEvents(temp) {
  const store = reopen(temp);
  try { return await store.listAuditEvents({ limit: 10000 }); } finally { await store.close(); }
}
const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
async function waitForPending(app) {
  while (!(await app.approvals.listForStaff(app.sessionId, () => false)).length) await new Promise((resolve) => setImmediate(resolve));
  return (await app.approvals.listForStaff(app.sessionId, () => false))[0];
}

function runChild(dataDir, command, args = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, dataDir, command, JSON.stringify(args)], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr, result: stdout.trim() ? JSON.parse(stdout.trim().split("\n").at(-1)) : null }));
  });
}

// REVIEW-1 (#16-B/C staff review evidence): the decision event commits before the change
// is applied. When applying then fails, the durable history must also say so; it must not
// leave a lone "success" decision as the only evidence of a change that never happened.
test("review #16 integration: a failed approval is durably recorded as a failure after its decision event", async (t) => {
  const app = await startTestApp({ patients, visits });
  t.after(() => app.close());

  // The proposed change targets a record that does not exist, so the real store refuses to apply it.
  const proposal = app.approvals.propose(app.sessionId, "upsert_patient", { id: "p-9999", name: "Never Saved" }, "chat");
  const pending = await waitForPending(app);
  const response = await app.fetch(`/api/actions/${pending.id}/approve`, json({ sessionId: app.sessionId }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Internal server error" });
  assert.equal((await proposal).approved, false);

  const review = (await durableEvents(app)).filter((event) => event.action.startsWith("approval_"));
  assert.deepEqual(review.map((event) => [event.action, event.outcome]), [["approval_approve", "success"], ["approval_apply", "failure"]],
    "the decision AND its failed outcome are both durable");
  const [decision, failure] = review;
  assert.equal(failure.requestId, decision.requestId, "both belong to the same HTTP request");
  assert.equal(failure.causationId, decision.eventId, "the failed outcome is caused by the decision");
  assert.deepEqual(failure.target, { type: "approval_action", id: pending.id });
  assert.deepEqual(failure.metadata, { decision: "approve", reason: "error", source: "http" });
  assert.equal((await durableEvents(app)).filter((event) => event.action === "patient.update").length, 0, "nothing was changed");
});

// REVIEW-1b: the same request ID + action dedupe also swallowed the not-found outcome of a decision.
test("review #16 integration: an approval that is gone by the time it is applied records not_found durably", async (t) => {
  const app = await startTestApp({ patients, visits });
  t.after(() => app.close());
  const proposal = app.approvals.propose(app.sessionId, "upsert_patient", { id: "p-0001", name: "Raced Away" }, "chat");
  const pending = await waitForPending(app);
  // Another reviewer takes the action between the route's ownership check and its claim.
  const realReject = app.approvals.reject.bind(app.approvals);
  const original = app.approvals.approve;
  app.approvals.approve = async (sessionId, id, reviewer) => {
    realReject(sessionId, id);
    return original.call(app.approvals, sessionId, id, reviewer);
  };
  const response = await app.fetch(`/api/actions/${pending.id}/approve`, json({ sessionId: app.sessionId }));
  assert.equal(response.status, 404);
  assert.equal((await proposal).approved, false);
  const review = (await durableEvents(app)).filter((event) => event.action.startsWith("approval_"));
  assert.deepEqual(review.map((event) => [event.action, event.outcome, event.metadata.reason ?? null]),
    [["approval_approve", "success", null], ["approval_apply", "failure", "not_found"]]);
  assert.equal(review[1].causationId, review[0].eventId);
});

async function legacyDir({ patients: legacyPatients = [], visits: legacyVisits = [] } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "vet-review-"));
  const dir = path.join(root, "memory");
  await mkdir(dir);
  await writeFile(path.join(dir, "patients.json"), JSON.stringify(legacyPatients));
  await writeFile(path.join(dir, "visits.json"), JSON.stringify(legacyVisits));
  return { root, dir };
}

// REVIEW-2 (#15-C/D), updated by #209: several real processes open the same never-migrated volume at once. None of
// them reads the legacy files, so all see one empty clinic. Then several real `migrate:legacy-json` processes import
// it at once: exactly one validated import commits, the rest report already_imported, and the source is retained once.
test("review #15/#209 integration: concurrent first opens initialize once; concurrent explicit imports commit exactly once", async (t) => {
  const { root, dir } = await legacyDir({ patients, visits });
  t.after(() => rm(root, { recursive: true, force: true }));
  const startAt = Date.now() + 400;
  const runs = await Promise.all(Array.from({ length: 4 }, () => runChild(dir, "open", { startAt })));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);
  for (const { result } of runs) assert.equal(result.patients, 0, "startup imports nothing");
  const initialized = runs.map(({ result }) => result.events.filter(({ action }) => action === "storage.migrate").map(({ eventId }) => eventId));
  assert.ok(initialized.every((ids) => ids.length === 1) && new Set(initialized.flat()).size === 1, "one shared initialization event");

  const cli = path.join(ROOT, "scripts", "migrate-legacy-json.js");
  const imports = await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "--source", dir, "--data-dir", dir, "--json"], { env: { PATH: process.env.PATH, HOME: process.env.HOME, VET_STORAGE: "sqlite" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  })));
  for (const run of imports) assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(imports.map(({ stdout }) => JSON.parse(stdout).outcome).sort(), ["already_imported", "already_imported", "already_imported", "imported"]);
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  t.after(() => store.close());
  assert.equal((await store.listPatients()).length, patients.length);
  assert.equal((await store.listAuditEvents()).filter(({ action, metadata }) => action === "storage.migrate" && metadata.patientCount > 0).length, 1, "one import event");
  const retained = (await readdir(path.join(dir, "backups"))).filter((name) => name.startsWith("legacy-import-"));
  assert.equal(retained.length, 1, "legacy sources are retained once");
});

// REVIEW-3 (#15-C): the same audit request ID appended concurrently from separate processes commits once.
test("review #15 integration: concurrent cross-process audit appends with one request ID commit one event", async (t) => {
  const { root, dir } = await legacyDir({ patients });
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal((await runChild(dir, "open")).code, 0);
  const startAt = Date.now() + 400;
  const runs = await Promise.all(Array.from({ length: 4 }, () => runChild(dir, "append", { requestId: "review-req-1", startAt })));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);
  assert.equal(new Set(runs.map(({ result }) => result.eventId)).size, 1, "every retry returns the one committed event");
  const store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  t.after(() => store.close());
  assert.equal((await store.listAuditEvents({ requestId: "review-req-1" })).length, 1);
});

// REVIEW-4 (#15-B, #16-C): after real HTTP flows that carry contact values, clinical text and a
// prompt, NO searchable audit event row in the real SQLite file contains any of those values.
test("review #16 e2e: real HTTP flows leave no contact, clinical, name or prompt values in stored audit events", async (t) => {
  const app = await startTestApp({ patients, visits });
  t.after(() => app.close());
  const uploaded = [{ name: "Upload Synthetic Ferret", species: "ferret", owner: { name: "Upload Synthetic Owner", phone: "555-019-3131", email: "upload@example.test", address: "31 Upload Way" } }];
  const preview = await app.fetch("/api/upload", json({ sessionId: app.sessionId, filename: "p.json", content: JSON.stringify(uploaded) }));
  assert.equal(preview.status, 200);
  const { pendingId } = (await preview.text()).trim().split("\n").map((line) => JSON.parse(line)).find((line) => line.type === "preview");
  const confirmed = await app.fetch("/api/upload/confirm", json({ sessionId: app.sessionId, pendingId }));
  assert.match(await confirmed.text(), /"created":1/);
  assert.equal((await app.fetch("/api/patients/p-0001/contact")).status, 200);
  assert.equal((await app.fetch("/api/patients")).status, 200);
  assert.equal((await app.fetch("/api/visits?patientId=p-0001")).status, 200);
  assert.equal((await app.fetch("/api/chat", json({ sessionId: app.sessionId, message: "Phone 555-019-4242 about Review Cat's synthetic limp" }))).status, 200);
  assert.equal((await app.fetch("/api/patients/p-0001/assign-veterinarian", json({ veterinarianId: null }))).status, 200);
  const proposal = app.approvals.propose(app.sessionId, "upsert_patient", { id: "p-0002", name: "Renamed Synthetic Dog", owner: { phone: "555-019-6060" } }, "chat");
  const pending = await waitForPending(app);
  assert.equal((await app.fetch(`/api/actions/${pending.id}/approve`, json({ sessionId: app.sessionId }))).status, 200);
  assert.equal((await proposal).approved, true);

  const db = new DatabaseSync(path.join(path.dirname(app.patientsPath), "vetscribe.sqlite"), { readOnly: true });
  t.after(() => db.close());
  const rows = db.prepare("SELECT event FROM audit_events ORDER BY sequence").all().map(({ event }) => event);
  const actions = rows.map((row) => JSON.parse(row).action);
  for (const expected of ["patient.create", "intake_preview", "patient_contact_read", "patient_list_read", "visit_list_read", "agent_turn", "visit.update", "approval_approve", "patient.update"]) {
    assert.ok(actions.includes(expected), `${expected} was durably recorded`);
  }
  const stored = rows.join("\n");
  for (const forbidden of [
    "555-019", "example.test", "Synthetic Review Lane", "Upload Way", "Synthetic Reviewer Owner", "Upload Synthetic Owner",
    "Review Cat", "Upload Synthetic Ferret", "Renamed Synthetic Dog", "synthetic limp", "Phone ",
  ]) assert.ok(!stored.includes(forbidden), `stored audit events must not contain ${forbidden}`);
  // The protected revision for the approved change exists outside searchable events and holds the value.
  const revision = db.prepare("SELECT entry FROM revisions WHERE kind = 'change' ORDER BY seq DESC LIMIT 1").get().entry;
  assert.ok(revision.includes("Renamed Synthetic Dog"), "protected revisions keep the before/after outside event metadata");
});

// REVIEW-5 (#16-A pagination): page boundaries and malformed offsets through real HTTP; each
// 200 response commits a scope that names exactly the rows it returned.
test("review #16 e2e: pagination boundaries disclose exactly the recorded scope and refuse malformed offsets", async (t) => {
  const many = Array.from({ length: 101 }, (_, i) => ({ id: `p-${String(i + 1).padStart(4, "0")}`, name: `Paged Pet ${i + 1}`, species: "cat" }));
  const app = await startTestApp({ patients: many });
  t.after(() => app.close());
  const expectations = [["", 100, "100"], ["?offset=100", 1, null], ["?offset=101", 0, null], ["?offset=9999999", 0, null]];
  for (const [query, size, next] of expectations) {
    const response = await app.fetch(`/api/patients${query}`);
    assert.equal(response.status, 200, query);
    assert.equal((await response.json()).length, size, query);
    assert.equal(response.headers.get("x-total-count"), "101");
    assert.equal(response.headers.get("x-next-offset"), next, query);
  }
  const malformed = ["?offset=01", "?offset=-1", "?offset=10000000", "?offset=1&offset=2", "?offset=1e2"];
  for (const query of malformed) {
    const response = await app.fetch(`/api/patients${query}`);
    assert.equal(response.status, 400, query);
    assert.doesNotMatch(await response.text(), /Paged Pet/);
  }
  const events = await durableEvents(app);
  const reads = events.filter((event) => event.action === "patient_list_read");
  assert.deepEqual(reads.map(({ scope }) => [scope.count, scope.recordIds.length, scope.truncated]), [[100, 100, false], [1, 1, false], [0, 0, false], [0, 0, false]]);
  assert.deepEqual(reads[1].scope.recordIds, ["p-0101"]);
  assert.equal(events.filter((event) => event.action === "request_rejected" && event.metadata.reason === "invalid").length, malformed.length, "every refused offset is a durable denial");
});

// REVIEW-6 (#16-C, #15-B): identity, clinic and request ID claimed by the client never reach the event.
test("review #16 e2e: client-supplied actor, clinic and request IDs cannot alter the committed mutation event", async (t) => {
  const app = await startTestApp({ patients, visits });
  t.after(() => app.close());
  const spoofedRequest = "11111111-2222-4333-8444-555555555555";
  const response = await app.fetch("/api/patients/p-0001/assign-veterinarian", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent", "X-Request-Id": spoofedRequest, "Idempotency-Key": spoofedRequest },
    body: JSON.stringify({ veterinarianId: null, actor: { type: "staff", id: "forged-admin", clinicId: "south", role: "admin" }, clinicId: "south", requestId: spoofedRequest }),
  });
  assert.equal(response.status, 200);
  const [event] = (await durableEvents(app)).filter((item) => item.action === "visit.update");
  assert.deepEqual(event.actor, { type: "anonymous", id: null, clinicId: null, role: null }, "local mode stays explicitly anonymous");
  assert.equal(event.clinicId, null);
  assert.notEqual(event.requestId, spoofedRequest);
  assert.match(event.requestId, /^[0-9a-f-]{36}$/);
  // A second identical request is a new operation, not a replay of the first.
  assert.equal((await app.fetch("/api/patients/p-0001/assign-veterinarian", json({ veterinarianId: null, requestId: spoofedRequest }))).status, 200);
  assert.equal((await durableEvents(app)).filter((item) => item.action === "visit.update").length, 2);
});

// REVIEW-7 (#23 x #16): a unique legacy ID that is valid for #23 but is not an audit token cannot be
// named in a durable scope. Disclosure must fail closed: generic 503, no protected bytes.
// Updated by #21 (resolves residual R-3) and #209: such an ID is refused by the one-time import, so the clinic is
// never served with it. The no-disclosure guarantee is unchanged: the refusal is generic and names no stored value.
test("review #16/#209 e2e: a legacy ID the audit scope cannot name is refused by the import without disclosing it", async () => {
  await assert.rejects(startTestApp({ patients: [...patients, { id: "legacy patient 7", name: "Space Id Pet", species: "cat", owner: { name: "Space Owner", phone: "555-019-0707" } }] }), (error) => {
    assert.equal(error.code, "LEGACY_INVALID");
    assert.doesNotMatch(String(error.message), /Space|Review Cat|555-019|legacy patient/);
    return true;
  });
});

// REVIEW-8 (#15-C concurrent processes, finite busy timeout): switching a brand-new database to WAL
// needs an exclusive lock and SQLite does not run the busy handler for it. A process that opens the
// volume while another process is still creating the database must wait (bounded), not fail.
// #36: deterministic. The child reports "held" once it has the lock and keeps it until this test sends
// "release", so host load can slow either side without letting the open finish before the release.
test("review #15 integration: opening while another process is creating the database waits instead of failing", async (t) => {
  const { root, dir } = await legacyDir({ patients });
  const holder = spawn(process.execPath, [CHILD, dir, "hold-new", "{}"], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise((resolve) => holder.on("close", resolve));
  holder.stdin.on("error", () => {});
  const release = () => { if (!holder.stdin.writableEnded) holder.stdin.end("release\n"); return exited; };
  let store;
  t.after(async () => { await release(); await store?.close(); await rm(root, { recursive: true, force: true }); });
  await waitForLine(holder.stdout, "held");
  store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  let released = false;
  const listing = store.listPatients().then((listed) => ({ listed, releasedFirst: released }));
  assert.equal(await isPending(listing, 200), true, "the open waits while the other process holds the lock");
  released = true;
  assert.equal(await release(), 0);
  const { listed, releasedFirst } = await listing;
  assert.equal(releasedFirst, true, "the open finished only after the other process released its lock");
  assert.deepEqual(listed.map(({ id }) => id), [], "#209: the new database starts empty; legacy files are not read");
  assert.equal((await store.listAuditEvents()).filter(({ action }) => action === "storage.migrate").length, 1);
});
