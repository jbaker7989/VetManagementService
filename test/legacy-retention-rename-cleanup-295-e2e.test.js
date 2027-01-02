// #295 end to end through the operator command, `npm run migrate:legacy-json`, in real processes on a disposable
// SQLite destination. The test-only seam test/helpers/failDirectorySync.mjs is preloaded with NODE_OPTIONS=--import and
// fails the backup directory's fsync after the rename with EIO. The command exits 1 with the closed code only, leaves no
// legacy-import-* directory (on two failing runs in a row), and a clean rerun imports with exactly one. Synthetic
// fixtures only (test/fixtures/legacy-json).
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "test", "fixtures", "legacy-json");
const FAULT = path.join(ROOT, "test", "helpers", "failDirectorySync.mjs");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const run = promisify(execFile);

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
function migrate(args, env) {
  return run(NPM, ["run", "--silent", "migrate:legacy-json", "--", ...args], { cwd: ROOT, timeout: 60000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, VET_EVAL_API_KEY: "", ...env } })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));
}
const retainedNames = async (dataDir) => (await readdir(path.join(dataDir, "backups")).catch(() => [])).filter((name) => name.includes("legacy-import-"));

test("#295 e2e AC1: migrate:legacy-json with an EIO after the rename exits 1, leaves no legacy-import-* directory, and a clean rerun keeps exactly one", { timeout: 120000 }, async (t) => {
  const source = await tempDir(t, "vet-295-src-");
  await cp(FIXTURE, source, { recursive: true, filter: (src) => path.basename(src) !== "README.md" });
  const dataDir = await tempDir(t, "vet-295-dest-");
  const env = { VET_STORAGE: "sqlite", VET_DATA_DIR: dataDir, VET_CLINIC_ID: "synthetic-clinic" };
  const faulty = { ...env, NODE_OPTIONS: `--import=${FAULT}`, VET_TEST_FAIL_DIRSYNC: "backup", VET_TEST_FAIL_DIRSYNC_TIMES: "1" };
  const leaks = (text) => [source, dataDir, "legacy-import-", "backups/", "Synthetic Biscuit", "Synthetic Pepper", "Example Owner"].filter((value) => text.includes(value));

  for (const args of [["--source", source], ["--source", source, "--json"]]) {
    const failed = await migrate(args, faulty);
    assert.equal(failed.code, 1, `the fault fails the import: ${failed.stderr}`);
    const line = args.includes("--json") ? JSON.stringify({ outcome: "failed", code: "EIO" })
      : "legacy-json import: failed (EIO)\nlegacy import: could not check for stale staging directories";
    assert.equal(failed.stderr.trim(), line);
    assert.deepEqual(leaks(failed.stdout + failed.stderr), [], "the output carries no paths or fixture values");
    assert.deepEqual(await retainedNames(dataDir), [], "no renamed or staging directory is left");
  }

  const imported = await migrate(["--source", source], env);
  assert.equal(imported.code, 0, imported.stderr);
  assert.equal(imported.stdout.trim(), "legacy-json import: imported patients=2 visits=1 changes=1");
  const names = await retainedNames(dataDir);
  assert.equal(names.length, 1, "exactly one retained directory after the clean rerun");
  assert.match(names[0], /^legacy-import-[0-9TZ.-]+$/);
});
