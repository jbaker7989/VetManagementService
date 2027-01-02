import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { STAGING_PREFIX, staleStagingReport, sweepStaleStaging } from "../lib/storage/legacyImport.js";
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
