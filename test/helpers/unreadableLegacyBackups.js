import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AUTHORITY_FILE } from "../../lib/storage/sqliteAuthority.js";

export const source = fileURLToPath(new URL("../fixtures/legacy-json/", import.meta.url));
export const env = { VET_STORAGE: "sqlite", VET_CLINIC_ID: "synthetic-clinic" };
export const modeSkip = process.platform === "win32" ? "requires POSIX directory mode bits"
  : process.getuid?.() === 0 && "root bypasses directory read permissions";
export const unchecked = { checked: false, reason: "unreadable" };
export const uncheckedLine = "legacy import: could not check for stale staging directories";

export async function backupFixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-310-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const backupDir = path.join(dataDir, "backups");
  await mkdir(backupDir, { mode: 0o700 });
  return { source, dataDir, backupDir };
}

export async function withUnreadableBackups(backupDir, run) {
  await chmod(backupDir, 0o300);
  try {
    await assert.rejects(readdir(backupDir), { code: "EACCES" });
    return await run();
  } finally {
    await chmod(backupDir, 0o700);
  }
}

export function importedState(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, AUTHORITY_FILE), { readOnly: true });
  try {
    const { value } = db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get();
    return {
      provenance: JSON.parse(value),
      records: db.prepare("SELECT count(*) AS count FROM records").get().count,
      revisions: db.prepare("SELECT count(*) AS count FROM revisions").get().count,
    };
  } finally { db.close(); }
}
