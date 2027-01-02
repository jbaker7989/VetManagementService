import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import { mkdir, readdir, rm, utimes } from "node:fs/promises";
import path from "node:path";
import { AUTHORITY_FILE } from "../lib/storage/sqliteAuthority.js";
import { STAGING_PREFIX, STALE_STAGING_AGE_MS, staleStagingReport } from "../lib/storage/legacyImport.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";
import { backupFixture, env, importedState, modeSkip, unchecked, uncheckedLine, withUnreadableBackups } from "./helpers/unreadableLegacyBackups.js";

test("#310 integration AC1/AC2: a mode-0300 backup directory permits a dry run with a closed diagnostic", { skip: modeSkip }, async (t) => {
  const { backupDir, ...options } = await backupFixture(t);
  await withUnreadableBackups(backupDir, async () => {
    const result = await migrateLegacyJson({ ...options, dryRun: true }, { env });
    assert.equal(result.outcome, "would_import");
    assert.deepEqual(result.staleStaging, unchecked);
    assert.equal(staleStagingReport(result.staleStaging), uncheckedLine);
    assert.equal(existsSync(path.join(options.dataDir, AUTHORITY_FILE)), false);
  });
  assert.deepEqual(await readdir(backupDir), []);
});

test("#310 integration AC1/AC2: an idempotent import on mode 0300 only adds the diagnostic", { skip: modeSkip }, async (t) => {
  const { backupDir, ...options } = await backupFixture(t);
  assert.equal((await migrateLegacyJson(options, { env })).outcome, "imported");
  const before = importedState(options.dataDir);
  await withUnreadableBackups(backupDir, async () => {
    const result = await migrateLegacyJson(options, { env });
    assert.equal(result.outcome, "already_imported");
    assert.deepEqual(result.staleStaging, unchecked);
    assert.equal(staleStagingReport(result.staleStaging), uncheckedLine);
  });
  assert.deepEqual(await readdir(backupDir), [before.provenance.retained]);
  assert.deepEqual(importedState(options.dataDir), before);
});

test("#310 integration AC1/AC2: a fresh import on mode 0300 refuses before creating or committing a copy", { skip: modeSkip }, async (t) => {
  const { backupDir, ...options } = await backupFixture(t);
  await withUnreadableBackups(backupDir, async () => {
    await assert.rejects(migrateLegacyJson(options, { env }), {
      name: "LegacyImportRefusal", code: "BACKUP_DIR_UNUSABLE", staleStaging: unchecked,
    });
  });
  const state = importedState(options.dataDir);
  assert.deepEqual(state.provenance.sources, []);
  assert.equal(state.provenance.retained, null);
  assert.equal(state.records, 0);
  assert.equal(state.revisions, 0);
  assert.deepEqual(await readdir(backupDir), []);
  assert.equal((await migrateLegacyJson(options, { env })).outcome, "imported", "restoring permissions allows a clean retry");
});

test("#310 V2 integration: a missing backup directory is a complete, empty sweep for a dry run and a fresh import", async (t) => {
  const { backupDir, ...options } = await backupFixture(t);
  await rm(backupDir, { recursive: true });
  const dry = await migrateLegacyJson({ ...options, dryRun: true }, { env });
  assert.equal(dry.outcome, "would_import");
  assert.equal(dry.staleStaging, undefined, "no notice for a directory that does not exist yet");
  const imported = await migrateLegacyJson(options, { env });
  assert.equal(imported.outcome, "imported");
  assert.equal(imported.staleStaging, undefined);
  assert.equal((await readdir(backupDir)).filter((name) => name.startsWith("legacy-import-")).length, 1);
});

test("#310 V2 integration: a staging directory removed between readdir and lstat is skipped and the other stale one is removed", async (t) => {
  const { backupDir, ...options } = await backupFixture(t);
  const old = new Date(Date.now() - STALE_STAGING_AGE_MS - 60_000);
  const vanishing = path.join(backupDir, `${STAGING_PREFIX}vanishing`);
  const stale = path.join(backupDir, `${STAGING_PREFIX}stale`);
  for (const directory of [vanishing, stale]) {
    await mkdir(directory);
    await utimes(directory, old, old);
  }
  const lstat = fs.lstat;
  t.mock.method(fs, "lstat", async (target, ...rest) => {
    if (target === vanishing) await rm(vanishing, { recursive: true }); // a real removal by another process
    return lstat.call(fs, target, ...rest);
  });
  const result = await migrateLegacyJson(options, { env });
  assert.equal(result.outcome, "imported");
  assert.deepEqual(result.staleStaging, { found: 1, removed: 1, minAgeMs: STALE_STAGING_AGE_MS });
  assert.deepEqual((await readdir(backupDir)).filter((name) => name.startsWith(STAGING_PREFIX)), []);
});
