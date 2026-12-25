// #131 END-TO-END: the admin recovery CLI (scripts/restore.js, `npm run restore`) as a real child process against
// a real temporary clinic volume. Reverting a cattle -> dog correction, or restoring a snapshot taken while the
// patient was cattle, when a visit holds an extra-label entry without a withdrawal time, is refused with a
// value-free message naming the visit. --force alone, a missing, blank or oversized reason are refused too. Only
// --force-prescription with a valid --reason proceeds, and the override is visible in the exported audit events.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { authorityFile, prescriptionStore } from "./helpers/retention.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const cli = path.join(repo, "scripts/restore.js");
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const REASON = "Herd record confirmed as cattle by the attending vet";
const EXTRA = Object.freeze({
  name: "SyntheticCliDrug", dosage: "1 mg/kg", frequency: "daily", route: "oral", instructions: "", prescribedBy: "Dr. Synthetic Vet",
  extraLabel: true, extraLabelJustification: "Synthetic justification for a different indication.", extraLabelDeparture: ["indication"],
});

async function runCli(dataDir, ...args) {
  const child = spawn(process.execPath, [cli, "--data-dir", dataDir, ...args]);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [status] = await once(child, "close");
  return { status, stdout, stderr };
}

test("#131 e2e: the recovery CLI refuses an unsafe species revert/restore and only a reasoned override proceeds, audited", async (t) => {
  const temp = await prescriptionStore({ visits: [] });
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const ctx = (sessionId) => ({ source: "test", sessionId, actor: staff });
  const { store } = temp;
  const { record: patient } = await store.mutatePatient({ name: "SyntheticCliHerd", species: "cattle", owner: { name: "Synthetic Owner" } }, ctx("p"));
  const { record: visit } = await store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("v"));
  await store.mutatePatient({ id: patient.id, species: "dog" }, ctx("correct"));
  await store.mutateVisit({ id: visit.id, medications: [EXTRA] }, ctx("rx"));
  const change = (await store.listChanges()).find((c) => c.type === "patient" && c.recordId === patient.id && c.before?.species === "cattle").id;
  const observed = async () => ({ patients: await store.listPatients(), visits: await store.listVisits(), events: (await store.listAuditEvents({ limit: 1000 })).length,
    snapshots: (await store.backups.listSnapshots()).length });
  const before = await observed();

  const usage = await runCli(dataDir);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /prescription\.force_species/);

  for (const extra of [[], ["--force"]]) {
    const refused = await runCli(dataDir, "revert", change, ...extra);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, new RegExp(`^error: Reverting change ${change} would leave visit ${visit.id} with an extra-label record`));
    assert.match(refused.stderr, /Nothing was changed\..*--force-prescription --reason/);
    for (const value of ["SyntheticCliDrug", "SyntheticCliHerd", patient.id, "cattle", "Synthetic Owner"]) assert.ok(!refused.stderr.includes(value), value);
    assert.doesNotMatch(refused.stderr, /\n\s+at /, "no stack trace");
  }
  const missing = await runCli(dataDir, "revert", change, "--force-prescription");
  assert.deepEqual([missing.status, /--force-prescription needs --reason/.test(missing.stderr)], [1, true]);
  for (const reason of ["   ", "  too short  ", "x".repeat(501)]) {
    const bad = await runCli(dataDir, "revert", change, "--force-prescription", "--reason", reason);
    assert.deepEqual([bad.status, /10 to 500 characters/.test(bad.stderr)], [1, true], reason);
  }
  const stray = await runCli(dataDir, "revert", change, "--reason", REASON);
  assert.deepEqual([stray.status, /--reason is only used with/.test(stray.stderr)], [1, true]);
  assert.deepEqual(await observed(), before, "no record, event or safety snapshot changed");

  const reverted = await runCli(dataDir, "revert", change, "--force-prescription", "--reason", REASON);
  assert.equal(reverted.status, 0, reverted.stderr);
  assert.match(reverted.stdout, /^Reverted change .*; overrode the species check for 1 visit \(audited as prescription\.force_species, kept in revision history\)\n$/);
  assert.equal((await store.listPatients()).find((p) => p.id === patient.id).species, "cattle");

  // The bad state is captured by a scheduled snapshot, then corrected to dog; restoring that snapshot is refused.
  const bad = await store.snapshot("scheduled");
  await store.mutatePatient({ id: patient.id, species: "dog" }, ctx("correct-again"));
  const beforeRestore = await observed();
  const refusedRestore = await runCli(dataDir, "restore", bad);
  assert.equal(refusedRestore.status, 1);
  assert.match(refusedRestore.stderr, new RegExp(`^error: Restoring snapshot ${bad} would leave visit ${visit.id} with`));
  assert.equal((await runCli(dataDir, "restore", bad, "--force")).status, 1, "--force does not override it for restore either");
  assert.deepEqual(await observed(), beforeRestore);

  // A corrupt snapshot body is refused (and quarantined) before any guard; nothing changes.
  const db = new DatabaseSync(authorityFile(temp));
  try { db.prepare("UPDATE snapshots SET body = ? WHERE id = ?").run(Buffer.from("corrupt"), (await store.backups.listSnapshots()).find((s) => s.trigger === "before-revert").id); } finally { db.close(); }
  const corrupt = await runCli(dataDir, "restore", (await store.backups.listSnapshots()).find((s) => s.trigger === "before-revert").id);
  assert.deepEqual([corrupt.status, /error: Invalid snapshot/.test(corrupt.stderr)], [1, true], corrupt.stderr);
  const afterCorrupt = await observed();
  assert.deepEqual([afterCorrupt.patients, afterCorrupt.visits, afterCorrupt.events], [beforeRestore.patients, beforeRestore.visits, beforeRestore.events]);

  const restored = await runCli(dataDir, "restore", bad, "--force-prescription", "--reason", REASON);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /^Restored snapshot .*; overrode the species check for 1 visit \(audited as prescription\.force_species/);

  // Queryable audit evidence through the same CLI.
  const exported = await runCli(dataDir, "export-events");
  assert.equal(exported.status, 0, exported.stderr);
  const events = exported.stdout.trim().split("\n").map((line) => JSON.parse(line));
  const overrides = events.filter((e) => e.action === "prescription.force_species");
  assert.deepEqual(overrides.map((e) => e.target), [{ type: "change", id: change }, { type: "snapshot", id: bad }]);
  assert.ok(overrides.every((e) => e.scope.recordIds[0] === visit.id && e.actor.type === "system" && !JSON.stringify(e).includes(REASON)));

  // An unrelated valid restore (the safety snapshot of the dog state) needs no flag and reports no override.
  const safety = (await store.backups.listSnapshots()).filter((s) => s.trigger === "before-restore").at(-1).id;
  const valid = await runCli(dataDir, "restore", safety);
  assert.equal(valid.status, 0, valid.stderr);
  assert.doesNotMatch(valid.stdout, /overrode/);
  assert.equal((await store.listPatients()).find((p) => p.id === patient.id).species, "dog");
});

// Review finding 1: a checksum-valid snapshot whose visit points at a patient missing after the restore is refused
// even when the extra-label entry carries a withdrawal time (a missing patient fails closed), with no side effects.
test("#131 e2e: restoring a valid snapshot that orphans an extra-label visit is refused and changes nothing", async (t) => {
  const temp = await prescriptionStore({ visits: [] });
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const ctx = (sessionId) => ({ source: "test", sessionId, actor: staff });
  const { store } = temp;
  const { record: patient } = await store.mutatePatient({ name: "SyntheticOrphanHerd", species: "cattle", owner: { name: "Synthetic Owner" } }, ctx("p"));
  const { record: visit } = await store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("v"));
  await store.mutateVisit({ id: visit.id, medications: [{ ...EXTRA, withdrawalTime: "Synthetic 28 day meat withdrawal" }] }, ctx("rx"));
  const current = await store.readState();
  // The snapshot keeps the visit exactly as saved (so #53's dropped check does not apply) but not its patient.
  const createdAt = new Date(Date.now() + 1000).toISOString();
  const id = `${createdAt.replace(/:/g, "-")}-abc131`;
  const patients = current.patients.filter((p) => p.id !== patient.id);
  const body = gzipSync(Buffer.from(JSON.stringify({ patients, visits: current.visits }), "utf8"));
  const db = new DatabaseSync(authorityFile(temp));
  const counts = () => ({
    revisions: db.prepare("SELECT COUNT(*) AS n FROM revisions").get().n,
    snapshots: db.prepare("SELECT COUNT(*) AS n FROM snapshots").get().n,
  });
  try {
    db.prepare("INSERT INTO snapshots (id, created_at, trigger, patients, visits, clinic_id, sha256, quarantined, body) VALUES (?, ?, 'scheduled', ?, ?, NULL, ?, 0, ?)")
      .run(id, createdAt, patients.length, current.visits.length, crypto.createHash("sha256").update(body).digest("hex"), body);
  } catch (error) { db.close(); throw error; }
  t.after(() => db.close());
  const before = { ...current, events: (await store.listAuditEvents({ limit: 1000 })).map((e) => e.eventId), ...counts() };

  for (const extra of [[], ["--force"]]) {
    const refused = await runCli(dataDir, "restore", id, ...extra);
    assert.equal(refused.status, 1, refused.stdout);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, new RegExp(`^error: Restoring snapshot ${id} would leave visit ${visit.id} with an extra-label record`));
    assert.match(refused.stderr, /a visit whose patient is missing never meets them/);
    for (const value of [patient.id, "SyntheticOrphanHerd", "SyntheticCliDrug", "cattle", "Synthetic 28 day meat withdrawal"]) assert.ok(!refused.stderr.includes(value), value);
  }
  const after = { ...await store.readState(), events: (await store.listAuditEvents({ limit: 1000 })).map((e) => e.eventId), ...counts() };
  assert.deepEqual(after, before, "patients, visits, audit events, revisions and snapshots unchanged");
});
