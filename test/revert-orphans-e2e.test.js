// #90 END-TO-END: the admin recovery CLI (scripts/restore.js, `npm run restore`) as a real child process against a
// real clinic volume. A patient creation with visits is never reverted, even with --force. A visit creation with
// medications is reverted only with --remove-prescriptions and a valid --reason, which is audited. A visit with
// no medications reverts as before. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { MEDICATION, prescriptionStore } from "./helpers/retention.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const cli = path.join(repo, "scripts/restore.js");
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const REASON = "Visit opened on the wrong patient by mistake";

async function runCli(dataDir, ...args) {
  const child = spawn(process.execPath, [cli, "--data-dir", dataDir, ...args]);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [status] = await once(child, "close");
  return { status, stdout, stderr };
}

test("#90 e2e: the recovery CLI never orphans visits and only removes a visit's medications with a reasoned, audited flag", async (t) => {
  const temp = await prescriptionStore({ visits: [] });
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const ctx = (sessionId) => ({ source: "test", sessionId, actor: staff });
  const { record: patient } = await temp.store.mutatePatient({ name: "SyntheticCli", species: "cat", owner: { name: "Synthetic Owner" } }, ctx("p"));
  const { record: plain } = await temp.store.mutateVisit({ patientId: patient.id, status: "checked-in" }, ctx("v1"));
  const { record: rx } = await temp.store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("v2"));
  await temp.store.mutateVisit({ id: rx.id, medications: [MEDICATION] }, ctx("rx"));
  const changes = await temp.store.listChanges();
  const created = (type, id) => changes.find((c) => c.type === type && c.recordId === id && c.before == null).id;

  const usage = await runCli(dataDir);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--remove-prescriptions --reason "<text>"/);

  // Patient creation with visits: refused, and --force does not help.
  for (const extra of [[], ["--force"]]) {
    const refused = await runCli(dataDir, "revert", created("patient", patient.id), ...extra);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /still reference it; nothing was changed/);
    assert.match(refused.stderr, /Revert or reassign those visits first/);
  }

  // Visit creation with medications: refused without the flag, with #53's flag, without or with a short reason.
  const rxChange = created("visit", rx.id);
  const plainRefusal = await runCli(dataDir, "revert", rxChange, "--force");
  assert.equal(plainRefusal.status, 1);
  assert.match(plainRefusal.stderr, /would delete visit .* and its 1 medication entry/);
  assert.match(plainRefusal.stderr, /--remove-prescriptions --reason/);
  assert.equal((await runCli(dataDir, "revert", rxChange, "--force", "--force-prescription", "--reason", REASON)).status, 1);
  const noReason = await runCli(dataDir, "revert", rxChange, "--force", "--remove-prescriptions");
  assert.equal(noReason.status, 1);
  assert.match(noReason.stderr, /--remove-prescriptions needs --reason/);
  const short = await runCli(dataDir, "revert", rxChange, "--force", "--remove-prescriptions", "--reason", "oops");
  assert.equal(short.status, 1);
  assert.match(short.stderr, /10 to 500 characters/);
  assert.equal((await temp.store.listVisits()).length, 2, "nothing changed");
  assert.equal((await temp.store.listPatients()).length, 2, "the seeded patient and the new one");

  const removed = await runCli(dataDir, "revert", rxChange, "--force", "--remove-prescriptions", "--reason", REASON);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /Reverted change .*removed 1 medication entry .*visit\.revert_prescription_removed/);
  const events = await temp.store.listAuditEvents({ limit: 1000 });
  const audit = events.find((e) => e.action === "visit.revert_prescription_removed");
  assert.deepEqual([audit.target, audit.metadata.count, audit.actor.type], [{ type: "change", id: rxChange }, 1, "system"]);

  // A visit with no medications reverts as before; then the patient creation reverts too.
  const plainRevert = await runCli(dataDir, "revert", created("visit", plain.id));
  assert.equal(plainRevert.status, 0, plainRevert.stderr);
  assert.doesNotMatch(plainRevert.stdout, /removed/);
  assert.equal((await runCli(dataDir, "revert", created("patient", patient.id))).status, 0);
  assert.deepEqual([(await temp.store.listVisits()).length, (await temp.store.listPatients()).some((p) => p.id === patient.id)], [0, false]);
});
