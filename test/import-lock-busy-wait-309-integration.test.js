import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AUTHORITY_FILE, BUSY_TIMEOUT_MS, LOCK_KIND } from "../lib/storage/sqliteAuthority.js";
import { IMPORT_LOCK, migrateLegacyJson } from "../scripts/migrate-legacy-json.js";

test("#309 integration AC2/AC3: overlapping imports outlast the SQLite busy timeout and keep the holder's fence", { timeout: 25_000 }, async (t) => {
  const source = fileURLToPath(new URL("fixtures/legacy-json/", import.meta.url));
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-309-integration-"));
  const env = { VET_STORAGE: "sqlite", VET_CLINIC_ID: "synthetic-clinic" };
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const options = { source, dataDir };
  const entered = Promise.withResolvers();
  let committedLease;
  let originalFence;
  const getLease = () => {
    const connection = new DatabaseSync(path.join(dataDir, AUTHORITY_FILE), { readOnly: true });
    try {
      return connection.prepare("SELECT fence, state, expires_at FROM leases WHERE kind = ? AND lease_key = ?")
        .get(LOCK_KIND, IMPORT_LOCK);
    } finally { connection.close(); }
  };
  const holder = migrateLegacyJson(options, { env, storeOptions: { hooks: {
    async beforeCommit() {
      originalFence = getLease().fence;
      entered.resolve();
      await delay(BUSY_TIMEOUT_MS + 3000);
    },
    afterCommit() { committedLease = { ...getLease(), observedAt: Date.now() }; },
  } } });
  await Promise.race([entered.promise, holder]);
  const second = migrateLegacyJson(options, { env });
  const [first, contender] = await Promise.allSettled([holder, second]);
  assert.equal(first.status, "fulfilled", first.reason?.code);
  assert.equal(first.value.outcome, "imported");
  if (contender.status === "rejected") assert.equal(contender.reason.code, "IMPORT_IN_PROGRESS");
  else assert.equal(contender.value.outcome, "already_imported");
  assert.equal(committedLease.fence, originalFence);
  assert.equal(committedLease.state, "held");
  assert.ok(committedLease.expires_at > committedLease.observedAt, "the lease is live as soon as the write commits");
  assert.equal((await migrateLegacyJson(options, { env })).outcome, "already_imported");
  assert.equal((await readdir(path.join(dataDir, "backups"))).filter((name) => name.startsWith("legacy-import-")).length, 1);
});
