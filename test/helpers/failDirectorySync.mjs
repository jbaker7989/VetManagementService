// #295 directory-sync fault seam for tests only. Retention flushes a directory entry change by opening the directory
// read-only and calling sync() on the handle (lib/storage/legacyImport.js syncDirectory). This seam makes that sync
// reject with EIO for the chosen directory, the host I/O fault the bug needs:
// - "backup": the backup directory, synced after the staging directory is renamed (the phase #295 is about);
// - "staging": a `.legacy-import-staging-*` directory, synced before the rename.
// Only directory handles opened with flag "r" are affected, so file copies and every other open behave normally.
// Loaded with `node --import`, it reads VET_TEST_FAIL_DIRSYNC (and VET_TEST_FAIL_DIRSYNC_TIMES, default every time).
// In-process tests call failDirectorySync() and the restore function it returns.
import path from "node:path";
import { promises as fsp } from "node:fs";

const MATCHERS = {
  backup: (target) => path.basename(target) === "backups",
  staging: (target) => path.basename(target).startsWith(".legacy-import-staging-"),
};

export function failDirectorySync(which, { times = Infinity } = {}) {
  const matches = MATCHERS[which];
  if (!matches) throw new Error(`unknown directory-sync fault: ${which}`);
  const { open } = fsp;
  const state = { failures: 0 };
  fsp.open = async function (target, flags, ...rest) {
    const handle = await open.call(this, target, flags, ...rest);
    if (flags === "r" && matches(String(target)) && state.failures < times && (await handle.stat()).isDirectory()) {
      handle.sync = async () => {
        state.failures += 1;
        throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO", errno: -5, syscall: "fsync" });
      };
    }
    return handle;
  };
  const restore = () => { fsp.open = open; };
  restore.state = state;
  return restore;
}

const which = process.env.VET_TEST_FAIL_DIRSYNC;
if (which) {
  const times = process.env.VET_TEST_FAIL_DIRSYNC_TIMES ? Number(process.env.VET_TEST_FAIL_DIRSYNC_TIMES) : Infinity;
  failDirectorySync(which, { times });
}
