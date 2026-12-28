// #293 end to end through the normal operator command, `npm run migrate:legacy-json`, on disposable synthetic
// fixtures with a planted orphan staging directory older than the set age. The dry run reports it; the import removes
// it and says so as a count, in text and in --json. No output names a path, a staging directory, a stamp or a fixture
// value. Real SQLite, real processes. Synthetic fixtures only (test/fixtures/legacy-json).
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { cp, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "test", "fixtures", "legacy-json");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const run = promisify(execFile);
const HOUR = 60 * 60 * 1000;
const STAMP = "2026-12-01T00-00-00.000Z";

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
async function plantOrphan(dataDir, n) {
  const orphan = path.join(dataDir, "backups", `.legacy-import-staging-${STAMP}-00000000${n}`);
  await mkdir(orphan, { recursive: true });
  await writeFile(path.join(orphan, "patients.json"), "[]");
  const when = new Date(Date.now() - 2 * HOUR);
  await utimes(orphan, when, when);
  return path.basename(orphan);
}
const stagingNames = async (dataDir) => (await readdir(path.join(dataDir, "backups"))).filter((name) => name.startsWith(".legacy-import-staging-"));

test("#293 e2e AC1: migrate:legacy-json reports and removes a stale staging directory as a count, with no paths", { timeout: 120000 }, async (t) => {
  const source = await tempDir(t, "vet-293-src-");
  await cp(FIXTURE, source, { recursive: true, filter: (src) => path.basename(src) !== "README.md" });
  const dataDir = await tempDir(t, "vet-293-dest-");
  const env = { VET_STORAGE: "sqlite", VET_DATA_DIR: dataDir, VET_CLINIC_ID: "synthetic-clinic" };
  const first = await plantOrphan(dataDir, 1);
  const leaks = (text) => [source, dataDir, first, STAMP, "backups/", "Synthetic Biscuit", "Synthetic Pepper", "Example Owner", "synthetic-clinic"]
    .filter((value) => text.includes(value));

  // 1. The dry run reports the orphan and keeps it.
  const dry = await migrate(["--source", source, "--dry-run"], env);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /^legacy-json import: would_import patients=2 visits=1 changes=1$/m);
  assert.match(dry.stdout, /^legacy-json import: found 1 stale staging directory older than 1h \(removed 0\); delete the backup directory's \.legacy-import-staging-\* entries once no import runs$/m);
  assert.deepEqual(leaks(dry.stdout + dry.stderr), []);
  assert.deepEqual(await stagingNames(dataDir), [first]);

  // 2. The import removes it and says so.
  const imported = await migrate(["--source", source], env);
  assert.equal(imported.code, 0, imported.stderr);
  assert.match(imported.stdout, /^legacy-json import: imported patients=2 visits=1 changes=1$/m);
  assert.match(imported.stdout, /^legacy-json import: removed 1 stale staging directory older than 1h$/m);
  assert.deepEqual(leaks(imported.stdout + imported.stderr), [], "the report carries no paths or fixture values");
  assert.deepEqual(await stagingNames(dataDir), []);

  // 3. With --json, the count is a field of the one object; a run with nothing stale has no such field or line.
  await plantOrphan(dataDir, 2);
  const json = await migrate(["--source", source, "--json"], env);
  assert.equal(json.code, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.outcome, "already_imported");
  assert.deepEqual(report.staleStaging, { found: 1, removed: 1, minAgeMs: HOUR });
  assert.deepEqual(leaks(json.stdout + json.stderr), []);
  const quiet = await migrate(["--source", source], env);
  assert.equal(quiet.stdout.trim(), "legacy-json import: already_imported patients=2 visits=1 changes=1");
});
