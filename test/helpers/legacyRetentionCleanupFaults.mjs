import path from "node:path";
import { promises as fs } from "node:fs";
import { importLegacyFixture } from "./legacyJson.js";

const isRetained = (target) => path.basename(String(target)).startsWith("legacy-import-");
const fault = (code, target) => Object.assign(new Error(`raw OS error at ${target}`), { code, path: target });

// Observe real renames and removals and inject faults only at the legacy retention boundary.
export function observeLegacyRetention(backupDir, { syncErrors = [], removeError, afterFirstRename } = {}) {
  const { open, rename, rm } = fs;
  const events = [];
  let syncCount = 0;
  let renamed = false;
  fs.open = async function (target, flags, ...args) {
    const handle = await open.call(this, target, flags, ...args);
    if (target !== backupDir || flags !== "r") return handle;
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      const retained = (await fs.readdir(backupDir)).filter(isRetained).length;
      events.push(`sync:${retained}`);
      const code = syncErrors[syncCount++];
      if (code) throw fault(code, target);
      await sync();
    };
    return handle;
  };
  fs.rename = async function (source, target, ...args) {
    await rename.call(this, source, target, ...args);
    if (path.dirname(target) !== backupDir || !isRetained(target)) return;
    events.push("rename");
    if (renamed) return;
    renamed = true;
    await afterFirstRename?.();
  };
  fs.rm = async function (target, ...args) {
    if (path.dirname(String(target)) === backupDir && isRetained(target)) {
      events.push("remove");
      if (removeError) throw fault(removeError, target);
    }
    return rm.call(this, target, ...args);
  };
  return {
    events,
    restore() { Object.assign(fs, { open, rename, rm }); },
  };
}

const mode = process.env.VET_TEST_LEGACY_RETENTION_CLEANUP;
if (mode) {
  const dataDir = process.env.VET_DATA_DIR;
  observeLegacyRetention(path.join(dataDir, "backups"), mode === "sync" ? { syncErrors: ["EIO", "EIO"] } : {
    removeError: "EACCES",
    // An older/direct importer can win without taking this CLI's import lock.
    afterFirstRename: () => importLegacyFixture(dataDir, {
      sourceDir: process.env.VET_TEST_LEGACY_SOURCE,
      clinicId: process.env.VET_CLINIC_ID,
    }),
  });
}
