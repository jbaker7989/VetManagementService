import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { discoverRetainedHistorySources } from "../lib/storage/legacyImport.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";
import { observeLegacyRetention } from "./helpers/legacyRetentionCleanupFaults.mjs";

const source = fileURLToPath(new URL("./fixtures/legacy-json", import.meta.url));
const env = { VET_STORAGE: "sqlite" };

function provenance(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get();
    return JSON.parse(row.value);
  } finally { db.close(); }
}

async function failedImport(t, faults) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-328-integration-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const backupDir = path.join(dataDir, "backups");
  const options = { source, dataDir };
  const original = Object.assign(new Error("injected import commit failure"), { code: "SYNTHETIC" });
  const observer = observeLegacyRetention(backupDir, faults);
  try {
    await assert.rejects(migrateLegacyJson(options, { env, storeOptions: {
      hooks: { beforeCommit() { throw original; } },
    } }), (error) => error === original);
  } finally { observer.restore(); }
  assert.equal(provenance(dataDir).retained ?? null, null, "the failed import did not publish provenance");
  return { options, backupDir, failure: original, events: observer.events };
}

test("#328 I1 AC1/AC3: a rollback removes the real retained copy, reports a failed cleanup sync and allows retry", async (t) => {
  const { options, backupDir, failure, events } = await failedImport(t, { syncErrors: [null, "EIO"] });
  assert.deepEqual(await readdir(backupDir), []);
  assert.deepEqual(await discoverRetainedHistorySources(backupDir), []);
  assert.deepEqual(failure.retentionCleanup, { phase: "renamed", code: "EIO" });
  assert.deepEqual(events, ["rename", "sync:1", "remove", "sync:0"]);

  assert.equal((await migrateLegacyJson(options, { env })).outcome, "imported");
  const { retained, patientCount } = provenance(options.dataDir);
  assert.equal(patientCount, 2);
  assert.deepEqual(await readdir(backupDir), [retained]);
  assert.deepEqual((await discoverRetainedHistorySources(backupDir)).map(({ label }) => label), [`backups/${retained}/changes.jsonl`]);
});

test("#328 I2 AC1/AC3: a failed removal preserves the primary rollback error and keeps raw cleanup details private", async (t) => {
  const { backupDir, failure, events } = await failedImport(t, { removeError: "EACCES" });
  const [retained] = await readdir(backupDir);
  assert.match(retained, /^legacy-import-[0-9TZ.-]+$/);
  assert.deepEqual(failure.retentionCleanup, { phase: "renamed", code: "EACCES" });
  assert.deepEqual(events, ["rename", "sync:1", "remove"]);
});
