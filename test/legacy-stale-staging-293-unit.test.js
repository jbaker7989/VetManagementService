// #293 unit: the stale staging filter, the sweep and its closed report. A `.legacy-import-staging-*` directory is
// stale when it is a real directory directly in the backup directory and its mtime is at least the set age old. The
// sweep counts (and, when asked, removes) only those; the report gives a count and the age, never a path or name.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import * as legacy from "../lib/storage/legacyImport.js";

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const stat = ({ directory = true, link = false, ageMs }) => ({ isDirectory: () => directory && !link, isSymbolicLink: () => link, mtimeMs: NOW - ageMs });

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function aged(target, ageMs) {
  const when = new Date(NOW - ageMs);
  await utimes(target, when, when);
}

test("#293 unit AC1: the set age is one hour and the prefix is the staging prefix retention uses", () => {
  assert.equal(legacy.STALE_STAGING_AGE_MS, HOUR);
  assert.equal(legacy.STAGING_PREFIX, ".legacy-import-staging-");
});

test("#293 unit AC1: the age filter keeps only real staging directories at least the set age old", () => {
  const is = (name, s) => legacy.isStaleStaging(name, s, { now: NOW, minAgeMs: HOUR });
  const name = ".legacy-import-staging-2026-12-28T10-00-00.000Z-000000042";
  assert.equal(is(name, stat({ ageMs: 2 * HOUR })), true, "two hours old");
  assert.equal(is(name, stat({ ageMs: HOUR })), true, "exactly the set age");
  assert.equal(is(name, stat({ ageMs: HOUR - 1 })), false, "younger than the set age");
  assert.equal(is(name, stat({ ageMs: -HOUR })), false, "a future mtime is not stale");
  assert.equal(is(name, stat({ ageMs: 2 * HOUR, link: true })), false, "a symlink");
  assert.equal(is(name, stat({ ageMs: 2 * HOUR, directory: false })), false, "a file");
  assert.equal(is("legacy-import-2026-12-28T10-00-00.000Z-000000042", stat({ ageMs: 2 * HOUR })), false, "a retained directory");
  assert.equal(is("legacy-import-staging-x", stat({ ageMs: 2 * HOUR })), false, "no leading dot");
  assert.equal(is(".legacy-import-staging-", stat({ ageMs: 2 * HOUR })), false, "the bare prefix");
});

test("#293 unit AC1: the sweep counts stale staging directories and removes them only when asked", async (t) => {
  const backups = await tempDir(t, "vet-293-unit-");
  const outside = await tempDir(t, "vet-293-outside-");
  const old = path.join(backups, ".legacy-import-staging-2026-12-28T09-00-00.000Z-000000001");
  const young = path.join(backups, ".legacy-import-staging-2026-12-28T11-59-00.000Z-000000002");
  const retained = path.join(backups, "legacy-import-2026-12-28T09-00-00.000Z-000000003");
  await mkdir(old);
  await writeFile(path.join(old, "patients.json"), "[]");
  await mkdir(young);
  await mkdir(retained);
  await writeFile(path.join(backups, ".legacy-import-staging-file"), "x");
  await symlink(outside, path.join(backups, ".legacy-import-staging-link"));
  for (const target of [old, retained, path.join(backups, ".legacy-import-staging-file"), outside]) await aged(target, 3 * HOUR);
  await aged(young, HOUR / 2);
  const before = (await readdir(backups)).sort();

  assert.deepEqual(await legacy.sweepStaleStaging(backups, { remove: false, now: NOW }), { found: 1, removed: 0, minAgeMs: HOUR });
  assert.deepEqual((await readdir(backups)).sort(), before, "reporting removes nothing");

  assert.deepEqual(await legacy.sweepStaleStaging(backups, { remove: true, now: NOW }), { found: 1, removed: 1, minAgeMs: HOUR });
  assert.deepEqual((await readdir(backups)).sort(), before.filter((name) => name !== path.basename(old)), "only the old staging directory is removed");
  assert.deepEqual(await readdir(outside), [], "a symlink's target is untouched");
});

test("#293/#310 unit AC1: a missing backup directory reports an incomplete scan", async (t) => {
  const missing = path.join(await tempDir(t, "vet-293-missing-"), "backups");
  assert.deepEqual(await legacy.sweepStaleStaging(missing, { remove: true }), { checked: false, reason: "unreadable" });
});

test("#293 unit AC1: the report gives a count and the age, never a path or directory name", () => {
  assert.equal(legacy.staleStagingReport({ found: 0, removed: 0, minAgeMs: HOUR }), null);
  assert.equal(legacy.staleStagingReport(undefined), null);
  assert.equal(legacy.staleStagingReport({ found: 2, removed: 2, minAgeMs: HOUR }), "legacy-json import: removed 2 stale staging directories older than 1h");
  assert.equal(legacy.staleStagingReport({ found: 1, removed: 1, minAgeMs: HOUR }), "legacy-json import: removed 1 stale staging directory older than 1h");
  const kept = legacy.staleStagingReport({ found: 3, removed: 1, minAgeMs: 90 * 60 * 1000 });
  assert.equal(kept, "legacy-json import: found 3 stale staging directories older than 90m (removed 1); delete the backup directory's .legacy-import-staging-* entries once no import runs");
  for (const message of [kept, legacy.staleStagingReport({ found: 1, removed: 0, minAgeMs: HOUR })]) {
    assert.doesNotMatch(message, /[/\\]|\d{4}-\d{2}-\d{2}T/, "no path separator or stamp");
  }
});
