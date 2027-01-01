// #295 unit: a retention that fails after its staging directory is renamed removes the renamed `legacy-import-*`
// directory before the error propagates, so #21 history discovery never reads an uncommitted copy and a retry does not
// add a second one. Failures before the rename behave as before (#250). The directory sync is failed with an injected
// EIO (test/helpers/failDirectorySync.mjs). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { discoverRetainedHistorySources, readLegacyStorage, retainLegacySources } from "../lib/storage/legacyImport.js";
import { failDirectorySync } from "./helpers/failDirectorySync.mjs";

const STAMP = "2026-12-28T00-00-00.000Z";

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-295-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "backups"));
  await writeFile(path.join(dir, "patients.json"), "[]");
  await writeFile(path.join(dir, "backups", "changes.jsonl"), '{"id":"c-295"}\n');
  const legacy = await readLegacyStorage({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json"), backupDir: path.join(dir, "backups") });
  return { legacy, backupDir: path.join(dir, "dest", "backups") };
}
const leftovers = async (backupDir) => (await readdir(backupDir)).filter((name) => name.includes("legacy-import-"));
const retainedLogs = async (backupDir) => (await discoverRetainedHistorySources(backupDir)).filter(({ kind }) => kind === "retained_change_log");

test("#295 unit AC1/AC2 (proven defect): an EIO on the backup directory sync after the rename leaves no legacy-import-* or staging directory", async (t) => {
  const { legacy, backupDir } = await setup(t);
  const restore = failDirectorySync("backup", { times: 1 });
  let failure;
  try { failure = await retainLegacySources(legacy.files, backupDir, STAMP).then(() => null, (error) => error); } finally { restore(); }
  assert.equal(restore.state.failures, 1, "the injected sync failure happened (after the rename)");
  assert.equal(failure?.code, "EIO", "the original error propagates");
  assert.equal(failure.syscall, "fsync");
  assert.deepEqual(await leftovers(backupDir), [], "no renamed or staging directory is left");
  assert.deepEqual(await retainedLogs(backupDir), [], "#21 discovery finds no retained source");
  assert.equal(failure.retentionCleanup, undefined, "a clean-up that succeeded records nothing");
});

test("#295 unit AC1: a retry after the failed sync succeeds with exactly one legacy-import-* directory", async (t) => {
  const { legacy, backupDir } = await setup(t);
  const restore = failDirectorySync("backup", { times: 1 });
  try { await assert.rejects(retainLegacySources(legacy.files, backupDir, STAMP), { code: "EIO" }); } finally { restore(); }
  const retained = await retainLegacySources(legacy.files, backupDir, STAMP);
  assert.deepEqual(await leftovers(backupDir), [path.basename(retained)]);
  assert.deepEqual((await retainedLogs(backupDir)).map(({ label }) => label), [`backups/${path.basename(retained)}/changes.jsonl`]);
});

test("#295 unit: an EIO on the staging directory sync (before the rename) behaves as before: staging removed, error propagates", async (t) => {
  const { legacy, backupDir } = await setup(t);
  const restore = failDirectorySync("staging");
  let failure;
  try { failure = await retainLegacySources(legacy.files, backupDir, STAMP).then(() => null, (error) => error); } finally { restore(); }
  assert.equal(restore.state.failures, 1);
  assert.equal(failure?.code, "EIO");
  assert.deepEqual(await leftovers(backupDir), []);
});

test("#295 unit: a failing rename removes the staging directory and propagates the rename error", async (t) => {
  const { legacy, backupDir } = await setup(t);
  const { rename } = fsp;
  fsp.rename = async () => { throw Object.assign(new Error("EXDEV: cross-device link not permitted, rename"), { code: "EXDEV" }); };
  let failure;
  try { failure = await retainLegacySources(legacy.files, backupDir, STAMP).then(() => null, (error) => error); } finally { fsp.rename = rename; }
  assert.equal(failure?.code, "EXDEV");
  assert.deepEqual(await leftovers(backupDir), []);
});

test("#295 unit AC1: a clean-up that fails after the rename does not hide the original error, and is recorded without a path", async (t) => {
  const { legacy, backupDir } = await setup(t);
  const restore = failDirectorySync("backup");
  const { rm: realRm } = fsp;
  const attempts = [];
  fsp.rm = async function (target, ...rest) {
    attempts.push(path.basename(String(target)));
    if (/^legacy-import-/.test(path.basename(String(target)))) throw Object.assign(new Error(`EACCES: permission denied, rm '${target}'`), { code: "EACCES" });
    return realRm.call(this, target, ...rest);
  };
  let failure;
  try { failure = await retainLegacySources(legacy.files, backupDir, STAMP).then(() => null, (error) => error); } finally { restore(); fsp.rm = realRm; }
  assert.equal(failure?.code, "EIO", "the original sync error, not the clean-up error");
  assert.ok(attempts.some((name) => /^legacy-import-/.test(name)), "the renamed directory was the clean-up target");
  assert.deepEqual(failure.retentionCleanup, { phase: "renamed", code: "EACCES" });
  const recorded = JSON.stringify(failure.retentionCleanup);
  assert.ok(!recorded.includes(backupDir) && !recorded.includes(path.sep), "the record carries no path");
  assert.ok(!failure.message.includes(backupDir), "the propagated message carries no path");
});
