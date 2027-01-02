import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { STAGING_PREFIX, STALE_STAGING_AGE_MS, staleStagingReport, sweepStaleStaging } from "../lib/storage/legacyImport.js";
import { unchecked, uncheckedLine } from "./helpers/unreadableLegacyBackups.js";

const backupDir = "/synthetic-private-backup";
const basename = STAGING_PREFIX + "synthetic-private-entry";

for (const operation of ["readdir", "lstat"]) {
  for (const code of ["EACCES", "EPERM", "ENOENT", "EIO"]) {
    test(`#310 unit AC1: ${operation} ${code} has the expected sweep outcome`, async (t) => {
      const target = operation === "readdir" ? backupDir : path.join(backupDir, basename);
      const failure = Object.assign(new Error(`synthetic filesystem error for ${target}`), { code, path: target });
      if (operation === "lstat") t.mock.method(fs, "readdir", async () => [basename]);
      t.mock.method(fs, operation, async () => { throw failure; });
      if (code === "EIO") {
        await assert.rejects(sweepStaleStaging(backupDir), (error) => error === failure);
      } else if (code === "ENOENT") {
        // V2: a missing backup directory, or an entry gone by lstat, leaves nothing to check: a complete, empty sweep.
        const summary = await sweepStaleStaging(backupDir);
        assert.deepEqual(summary, { found: 0, removed: 0, minAgeMs: STALE_STAGING_AGE_MS });
        assert.equal(staleStagingReport(summary), null);
      } else {
        const summary = await sweepStaleStaging(backupDir);
        assert.deepEqual(summary, unchecked);
        assert.equal(staleStagingReport(summary), uncheckedLine);
      }
    });
  }
}

test("#310 unit AC1: the sweep leaves candidates alone when a later entry cannot be checked", async (t) => {
  const now = 2 * 60 * 60 * 1000;
  t.mock.method(fs, "readdir", async () => [basename, STAGING_PREFIX + "denied"]);
  t.mock.method(fs, "lstat", async (target) => {
    if (path.basename(target) !== basename) throw Object.assign(new Error("synthetic denial"), { code: "EPERM" });
    return { isDirectory: () => true, isSymbolicLink: () => false, mtimeMs: 0 };
  });
  const remove = t.mock.method(fs, "rm", async () => {});
  assert.deepEqual(await sweepStaleStaging(backupDir, { remove: true, now }), unchecked);
  assert.equal(remove.mock.callCount(), 0);
});

test("#310 V2 unit: an entry that vanishes before lstat is skipped and the rest of the sweep continues", async (t) => {
  const now = 2 * 60 * 60 * 1000;
  const vanished = STAGING_PREFIX + "vanished";
  t.mock.method(fs, "readdir", async () => [vanished, basename]);
  t.mock.method(fs, "lstat", async (target) => {
    if (path.basename(target) === vanished) throw Object.assign(new Error("synthetic vanish"), { code: "ENOENT" });
    return { isDirectory: () => true, isSymbolicLink: () => false, mtimeMs: 0 };
  });
  const remove = t.mock.method(fs, "rm", async () => {});
  assert.deepEqual(await sweepStaleStaging(backupDir, { remove: true, now }), { found: 1, removed: 1, minAgeMs: STALE_STAGING_AGE_MS });
  assert.deepEqual(remove.mock.calls.map((call) => path.basename(call.arguments[0])), [basename]);
});
