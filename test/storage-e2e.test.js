// #15 end-to-end tests through the normal entry points: the HTTP API (real createApp + real store),
// a process restart, and the operator recovery CLI (scripts/restore.js). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { createVeterinarianRoster } from "../lib/veterinarians.js";
import { createStore } from "../lib/store.js";
import { startTestApp } from "./helpers/app.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const cli = path.join(repo, "scripts/restore.js");

async function runCli(dataDir, ...args) {
  const proc = spawn(process.execPath, [cli, "--data-dir", dataDir, ...args]);
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  proc.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [status] = await once(proc, "close");
  return { status, stdout, stderr };
}

const ndjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });

async function appWithRoster(t, seed) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-e2e-roster-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rosterPath = path.join(dir, "veterinarians.json");
  await writeFile(rosterPath, JSON.stringify([{ id: "vet-a", name: "Dr. A Example" }]));
  const app = await startTestApp({ ...seed, veterinarians: createVeterinarianRoster({ path: rosterPath }) });
  t.after(() => app.close());
  return app;
}

test("#15 e2e 15-A/B/C: HTTP assignment commits visit and event together; restart and CLI export observe the same event", async (t) => {
  const app = await appWithRoster(t, { patients: [{ id: "p-0001", name: "Rex", species: "dog", owner: { name: "Synthetic Owner", phone: "555-0100" } }] });
  const response = await app.fetch("/api/patients/p-0001/assign-veterinarian", json({ veterinarianId: "vet-a", reasonForVisit: "Synthetic limp" }));
  assert.equal(response.status, 200);
  const visit = await response.json();
  assert.equal(visit.assignedVeterinarian, "Dr. A Example");
  const dataDir = path.dirname(app.patientsPath);

  // Restart: a brand-new store instance sees the committed visit and its event.
  const restarted = createStore({ patientsPath: app.patientsPath, visitsPath: app.visitsPath });
  t.after(() => restarted.close());
  assert.equal((await restarted.listVisits()).find(({ id }) => id === visit.id).assignedVeterinarian, "Dr. A Example");
  const [event] = (await restarted.listAuditEvents()).filter(({ action, target }) => action === "visit.create" && target?.id === visit.id);
  assert.ok(event, "the HTTP mutation committed an audit event");
  assert.equal(event.outcome, "success");
  assert.deepEqual(event.actor, { type: "anonymous", id: null, clinicId: null, role: null }, "local mode is explicitly anonymous");
  assert.equal(event.metadata.source, "ui");
  assert.ok(event.protectedRevisionRef);

  // Operator export: NDJSON events, repeatable, deduplicated by eventId.
  const first = await runCli(dataDir, "export-events");
  const second = await runCli(dataDir, "export-events");
  assert.equal(first.status, 0, first.stderr);
  const exported = [...ndjson(first.stdout), ...ndjson(second.stdout)];
  const unique = new Map(exported.map((entry) => [entry.eventId, entry]));
  assert.equal(unique.size, ndjson(first.stdout).length, "re-export of the same events dedupes by eventId");
  assert.deepEqual(unique.get(event.eventId), event, "CLI sees the same committed event after restart");
  assert.doesNotMatch(first.stdout, /555-0100|Synthetic Owner|Synthetic limp/, "export carries no sensitive values");
  const after = await runCli(dataDir, "export-events", "--after", String(event.sequence));
  assert.equal(ndjson(after.stdout).some(({ eventId }) => eventId === event.eventId), false);

  const changes = await runCli(dataDir, "list-changes");
  assert.match(changes.stdout, new RegExp(`event=${event.eventId}`), "change list links protected revisions to events");
});

test("#15 e2e 15-A/B: HTTP structured upload confirm commits every patient with its own event", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const upload = await app.fetch("/api/upload", json({ sessionId: app.sessionId, filename: "patients.csv", content: "name,species,owner.name\nPip,dog,Synthetic One\nMoss,cat,Synthetic Two\n" }));
  const preview = ndjson(await upload.text()).find(({ type }) => type === "preview");
  assert.equal(preview.created, 2);
  const confirmed = await app.fetch("/api/upload/confirm", json({ sessionId: app.sessionId, pendingId: preview.pendingId }));
  const summary = ndjson(await confirmed.text()).find(({ type }) => type === "summary");
  assert.equal(summary.created, 2);
  const restarted = createStore({ patientsPath: app.patientsPath, visitsPath: app.visitsPath });
  t.after(() => restarted.close());
  const events = (await restarted.listAuditEvents()).filter(({ action }) => action === "patient.create");
  assert.deepEqual(events.map(({ target }) => target.id).sort(), summary.patients.map(({ id }) => id).sort());
  assert.ok(events.every(({ metadata, requestId, causationId }) => metadata.source === "upload-confirm" && requestId && causationId));
  assert.deepEqual((await app.store.listPatients()).map(({ name }) => name), ["Pip", "Moss"], "authority contains the confirmed upload");
});

test("#15 e2e 15-D: CLI restore and revert route through the authority, retain the audit chain and refuse foreign clinics", async (t) => {
  const app = await startTestApp({ patients: [{ id: "p-0001", name: "Before", species: "cat" }] });
  t.after(() => app.close());
  const dataDir = path.dirname(app.patientsPath);
  await app.store.bindClinic("north");
  await app.store.snapshot(); // #80: edits take no snapshot of their own; restore from the scheduled one
  const { event: change } = await app.store.mutatePatient({ id: "p-0001", name: "After" }, { source: "chat", sessionId: "s" });
  const snapshots = (await runCli(dataDir, "list-snapshots")).stdout.trim().split("\n");
  const snapshotId = snapshots[0].split(/\s+/)[0];
  const beforeRestore = await app.store.listAuditEvents();

  const restore = await runCli(dataDir, "restore", snapshotId);
  assert.equal(restore.status, 0, restore.stderr);
  assert.match(restore.stdout, /previous state saved as snapshot/);
  assert.equal((await app.store.findPatient({ id: "p-0001" })).name, "Before", "the running store reads the restored authority");
  assert.equal((await app.store.listPatients())[0].name, "Before");
  const afterRestore = await app.store.listAuditEvents();
  assert.deepEqual(afterRestore.slice(0, beforeRestore.length), beforeRestore, "restore never deletes prior audit events");
  const restoreEvent = afterRestore.find(({ action }) => action === "storage.restore");
  assert.ok(restoreEvent);
  assert.equal(restoreEvent.actor.type, "system");
  assert.equal(restoreEvent.clinicId, "north");
  assert.ok(restoreEvent.sequence > change.sequence);

  const revert = await runCli(dataDir, "revert", change.protectedRevisionRef, "--force");
  assert.equal(revert.status, 0, revert.stderr);
  const revertEvent = (await app.store.listAuditEvents()).find(({ action }) => action === "patient.revert");
  assert.equal(revertEvent.causationId, change.eventId, "revert links to the event it undoes");

  // #140: snapshots are database rows. Plant a foreign-clinic and an invalid one next to the real snapshot.
  const content = await app.store.backups.readSnapshot(snapshotId);
  const plant = async (id, body) => {
    const bytes = gzipSync(Buffer.from(JSON.stringify(body)));
    await app.store.backups.authority.write(async (tx) => { await tx.insertSnapshot({ id, createdAt: "2027-01-01T00:00:00.000Z", trigger: "scheduled",
      patients: 1, visits: 0, clinicId: body.clinicId ?? null, sha256: createHash("sha256").update(bytes).digest("hex"), body: bytes }); });
    return id;
  };
  const foreignId = await plant("2027-01-01T00-00-00.000Z-f0f0f0", { ...content, clinicId: "south" });
  const refused = await runCli(dataDir, "restore", foreignId);
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stderr, /south|north|Before|After/, "refusal does not echo clinic or record values");
  const invalidId = await plant("2027-01-01T00-00-00.001Z-0f0f0f", { ...content, patients: [null] });
  assert.equal((await runCli(dataDir, "restore", invalidId)).status, 1, "invalid snapshots are rejected");
  assert.equal((await app.store.findPatient({ id: "p-0001" })).name, "Before", "refused restores change nothing");
});
