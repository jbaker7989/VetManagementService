// #53 MA-11 END-TO-END: the admin recovery CLI (scripts/restore.js, `npm run restore`) is the normal entry point
// for revert and snapshot restore. A real child process against a real clinic volume must refuse to drop a saved
// prescription record, accept only --force-prescription with a valid --reason, audit the forced removal and keep
// the old entry in protected history. The real-provider archive E2E for the retained classes is
// test/archive/retention.archive.test.js (npm run test:archive). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { MEDICATION, prescriptionStore } from "./helpers/retention.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const cli = path.join(repo, "scripts/restore.js");
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

async function runCli(dataDir, ...args) {
  const child = spawn(process.execPath, [cli, "--data-dir", dataDir, ...args]);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [status] = await once(child, "close");
  return { status, stdout, stderr };
}

test("retention-e2e: the recovery CLI refuses to revert away a saved prescription and audits a reasoned forced removal", async (t) => {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const snapshotId = await temp.store.snapshot();
  await temp.store.upsertVisit({ id: "v-0001", medications: [MEDICATION] }, { source: "test", sessionId: "rx-e2e", actor: staff });
  const saved = (await temp.store.listVisits())[0].medications[0];
  const change = (await temp.store.listChanges()).find((c) => c.type === "visit" && c.after?.medications?.length === 1);

  const usage = await runCli(dataDir);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--force-prescription --reason "<text>"/);

  const refused = await runCli(dataDir, "revert", change.id);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /would remove 1 saved prescription record/);
  assert.match(refused.stderr, /--force-prescription --reason/);
  const refusedRestore = await runCli(dataDir, "restore", snapshotId);
  assert.equal(refusedRestore.status, 1);
  assert.match(refusedRestore.stderr, /would remove 1 saved prescription record/);
  // A flag without a reason, or a reason that is too short, is refused before anything changes.
  assert.equal((await runCli(dataDir, "revert", change.id, "--force-prescription")).status, 1);
  const short = await runCli(dataDir, "revert", change.id, "--force-prescription", "--reason", "oops");
  assert.equal(short.status, 1);
  assert.match(short.stderr, /10 to 500 characters/);
  assert.equal((await runCli(dataDir, "revert", change.id, "--reason", "A reason without the flag")).status, 1);
  assert.deepEqual((await temp.store.listVisits())[0].medications, [saved]);
  assert.equal(JSON.parse(await readFile(temp.visitsPath, "utf8"))[0].medications.length, 1);

  const reason = "Duplicate entry created during a training session";
  const forced = await runCli(dataDir, "revert", change.id, "--force-prescription", "--reason", reason);
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /Reverted change .*removed 1 saved prescription record.*audited/);
  assert.deepEqual((await temp.store.listVisits())[0].medications, []);

  const events = await temp.store.listAuditEvents({ limit: 1000 });
  const audit = events.find((e) => e.action === "prescription.force_removed");
  assert.deepEqual([audit.target, audit.metadata.count, audit.actor.type], [{ type: "change", id: change.id }, 1, "system"]);
  // The old entry is still in protected history, reachable from the event's revision reference.
  const history = await temp.store.listChanges();
  assert.ok(history.some((c) => c.id === change.id && c.after.medications[0].prescribedAt === saved.prescribedAt));
  const listed = await runCli(dataDir, "list-changes");
  assert.match(listed.stdout, new RegExp(`${change.id} .* updated visit v-0001`));
});
