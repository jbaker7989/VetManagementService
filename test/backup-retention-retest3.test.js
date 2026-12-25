// Round 5 re-test 3 for #80 (Claude tester): quarantine must not permanently hide a valid snapshot after a
// transient read error. All records and filesystem paths are synthetic.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createBackups } from "../lib/backups.js";
import { createTempStore } from "./helpers/app.js";

const START = Date.parse("2026-12-01T00:00:00.000Z");

// #140: snapshots live in the database; the transient read error now meets the one-time import of a legacy file.
test("#80 re-test 3 / #140 integration: a transient read error during the legacy import does not permanently hide a valid scheduled snapshot", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Cat", species: "cat" }] });
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  await fs.mkdir(dir, { recursive: true });
  const morning = "2026-12-01T00-00-00.000Z-a1b2c3";
  const target = path.join(dir, `snapshot-${morning}.json`);
  await fs.writeFile(target, JSON.stringify({ id: morning, createdAt: "2026-12-01T00:00:00.000Z", trigger: "scheduled",
    patients: [{ id: "p-0001", name: "Synthetic Cat", species: "cat" }], visits: [] }));
  const backups = createBackups({ dir, store: temp.store, now: () => new Date(START) });

  // The import meets one transient failure (too many open files) on the morning snapshot.
  const originalRead = fs.readFile;
  let failed = false;
  const spy = mock.method(fs, "readFile", async function (file, ...args) {
    if (String(file) === target && !failed) {
      failed = true;
      throw Object.assign(new Error("Synthetic transient failure"), { code: "EMFILE" });
    }
    return originalRead.call(this, file, ...args);
  });
  const logSpy = mock.method(console, "error", () => {});
  t.after(() => { spy.mock.restore(); logSpy.mock.restore(); });
  assert.deepEqual(await backups.listSnapshots(), [], "not imported while unreadable");
  spy.mock.restore();
  logSpy.mock.restore();
  assert.ok(failed, "the transient failure was injected");

  // The file is intact and readable again; the morning snapshot must be imported, listed and restorable.
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [morning],
    "a valid snapshot must not stay hidden after a transient read error");
  await temp.store.upsertPatient({ id: "p-0001", notes: "afternoon edit" }, { source: "test", sessionId: "s" });
  await assert.doesNotReject(backups.restoreSnapshot(morning, { actor: { type: "system", id: "test" } }));
});
