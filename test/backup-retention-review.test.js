// Round 5 reviewer coverage. All records and filesystem paths are synthetic.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createBackups, snapshotsToPrune } from "../lib/backups.js";
import { createTempStore } from "./helpers/app.js";

const START = Date.parse("2026-12-01T00:00:00.000Z");
const DAY = 86400000;
const policy = { retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 };

async function fixture(t, options = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Cat", species: "cat" }] });
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const backups = createBackups({ dir, store: temp.store, now: () => new Date(START), ...options });
  return { temp, dir, backups };
}

test("#80 review unit: UTC retention keeps the exact cutoff and prunes one millisecond before it", () => {
  const entries = [-1, 0, 1].map((offset) => {
    const createdAt = new Date(START + offset).toISOString();
    return { id: `${createdAt.replace(/:/g, "-")}-000001`, createdAt, trigger: "scheduled", patients: 0, visits: 0 };
  });
  assert.deepEqual(snapshotsToPrune(entries, { ...policy, now: new Date(START + 30 * DAY) }), [entries[0].id]);
});

test("#80 review integration: concurrent backup instances enforce the shared safety retention count", { timeout: 10000 }, async (t) => {
  const { temp, dir, backups } = await fixture(t, { maxSafetySnapshots: 1 });
  await backups.snapshot("shutdown");
  await temp.store.upsertPatient({ id: "p-0001", notes: "Changed synthetic record" });
  const other = createBackups({ dir, store: temp.store, now: () => new Date(START + 1000), maxSafetySnapshots: 1 });
  const indexPath = path.join(dir, "index.json");
  const originalRead = fs.readFile;
  let readers = 0;
  let release;
  // Holds the first index reader until a second instance also reads it (the unserialised interleaving), or
  // until 250 ms pass. A correct per-directory lock never lets the second read start while the first
  // snapshot is in flight, so waiting forever for two readers would deadlock the fixed code (see converge.md).
  const bothRead = new Promise((resolve) => { release = resolve; setTimeout(resolve, 250).unref(); });
  const spy = mock.method(fs, "readFile", async function (file, ...args) {
    const result = await originalRead.call(this, file, ...args);
    if (String(file) === indexPath) {
      readers++;
      if (readers === 2) release();
      await bothRead;
    }
    return result;
  });
  t.after(() => spy.mock.restore());
  const results = await Promise.allSettled([backups.snapshot("before-restore"), other.snapshot("before-revert")]);
  spy.mock.restore();
  assert.ok(results.every((result) => result.status === "fulfilled"), JSON.stringify(results));
  assert.equal((await backups.listSnapshots()).length, 1, "the shared directory must retain only the newest safety snapshot");
});

test("#80 review / #140 integration: a failed snapshot write can be retried for unchanged state", async (t) => {
  const { backups } = await fixture(t);
  const originalWrite = backups.authority.write;
  let failed = false;
  const spy = mock.method(backups.authority, "write", async function (...args) {
    if (!failed) {
      failed = true;
      throw Object.assign(new Error("Synthetic storage I/O failure"), { code: "STORAGE_WRITE_FAILED" });
    }
    return originalWrite.apply(this, args);
  });
  t.after(() => spy.mock.restore());
  await assert.rejects(backups.snapshot("scheduled"), /Synthetic storage I\/O failure/);
  spy.mock.restore();
  assert.deepEqual(await backups.listSnapshots(), [], "a failed write commits nothing");
  const retry = await backups.snapshot("scheduled");
  assert.ok(retry, "a failed snapshot must remain retryable and return a recoverable snapshot id");
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [retry], "the successful retry is committed");
});

test("#80 review / #140 integration: a legacy file with an invalid timestamp is imported with the time its id carries", async (t) => {
  const { dir, backups } = await fixture(t);
  await fs.mkdir(dir, { recursive: true });
  const id = "2026-11-30T08-00-00.000Z-0a0b0c";
  await fs.writeFile(path.join(dir, `snapshot-${id}.json`), JSON.stringify({ id, createdAt: "not-a-timestamp", trigger: "scheduled", patients: [], visits: [] }));
  assert.deepEqual(await backups.listSnapshots(), [{ id, createdAt: "2026-11-30T08:00:00.000Z", trigger: "scheduled", patients: 0, visits: 0 }]);
});
