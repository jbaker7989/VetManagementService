import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { AUTHORITY_FILE } from "../lib/storage/sqliteAuthority.js";
import { staleStagingReport } from "../lib/storage/legacyImport.js";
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
