import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const source = fileURLToPath(new URL("fixtures/legacy-json/", import.meta.url));
const hook = new URL("helpers/holdLegacyImportCommit.mjs", import.meta.url);

test("#309 e2e AC1/AC2: a second npm import refuses with exit 2 and one closed line while SQLite is busy", { timeout: 25_000 }, async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-309-e2e-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const entered = Promise.withResolvers();
  const watcher = watch(dataDir, (_, name) => { if (name === "holder-ready") entered.resolve(true); });
  t.after(() => watcher.close());
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", VET_STORAGE: "sqlite", VET_CLINIC_ID: "synthetic-clinic" };
  const migrate = (extra = {}) => run(process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "--silent", "migrate:legacy-json", "--", "--source", source, "--data-dir", dataDir],
    { cwd: root, env: { ...env, ...extra }, timeout: 19_000 })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));

  const first = migrate({ NODE_OPTIONS: `--import=${hook.href}`, VET_TEST_LEGACY_IMPORT_READY: path.join(dataDir, "holder-ready") });
  assert.equal(await Promise.race([entered.promise, first]), true, "the first CLI reached its import commit");
  const [holder, contender] = await Promise.all([first, migrate()]);
  assert.deepEqual(contender, { code: 2, stdout: "", stderr: "legacy-json import: refused (IMPORT_IN_PROGRESS)\n" });
  assert.deepEqual(holder, { code: 0,
    stdout: "legacy-json import: imported patients=2 visits=1 changes=1\nlegacy import: could not check for stale staging directories\n",
    stderr: "" });
});
