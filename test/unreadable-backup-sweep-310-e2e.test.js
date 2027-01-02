import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdir, rmdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { backupFixture, env, modeSkip, source, unchecked, uncheckedLine, withUnreadableBackups } from "./helpers/unreadableLegacyBackups.js";

const run = promisify(execFile);
const cwd = fileURLToPath(new URL("../", import.meta.url));
const counts = "patients=2 visits=1 changes=1";

function migrate(dataDir, ...options) {
  const args = ["run", "--silent", "migrate:legacy-json", "--", "--source", source, "--data-dir", dataDir, ...options];
  return run(process.platform === "win32" ? "npm.cmd" : "npm", args,
    { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, timeout: 15_000 })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
}

test("#310 e2e AC1/AC2: npm dry run and rerun exit 0 with one value-free sweep notice", { skip: modeSkip }, async (t) => {
  const { dataDir, backupDir } = await backupFixture(t);
  await withUnreadableBackups(backupDir, async () => {
    assert.deepEqual(await migrate(dataDir, "--dry-run"), {
      code: 0, stdout: `legacy-json import: would_import ${counts}\n${uncheckedLine}\n`, stderr: "",
    });
  });
  assert.deepEqual(await migrate(dataDir), { code: 0, stdout: `legacy-json import: imported ${counts}\n`, stderr: "" });
  const retained = await readdir(backupDir);
  await withUnreadableBackups(backupDir, async () => {
    assert.deepEqual(await migrate(dataDir), {
      code: 0, stdout: `legacy-json import: already_imported ${counts}\n${uncheckedLine}\n`, stderr: "",
    });
    const result = await migrate(dataDir, "--json");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(JSON.parse(result.stdout).outcome, "already_imported");
    assert.deepEqual(JSON.parse(result.stdout).staleStaging, unchecked);
    for (const value of [source, dataDir, path.basename(retained[0]), env.VET_CLINIC_ID]) assert.equal(result.stdout.includes(value), false);
  });
  assert.deepEqual(await readdir(backupDir), retained);
});

test("#310 e2e AC1/AC2: npm fresh import produces a closed refusal in both text and JSON on mode 0300", { skip: modeSkip }, async (t) => {
  const { dataDir, backupDir } = await backupFixture(t);
  await withUnreadableBackups(backupDir, async () => {
    assert.deepEqual(await migrate(dataDir), {
      code: 2, stdout: "", stderr: `legacy-json import: refused (BACKUP_DIR_UNUSABLE)\n${uncheckedLine}\n`,
    });
    const result = await migrate(dataDir, "--json");
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.deepEqual(JSON.parse(result.stderr), { outcome: "refused", code: "BACKUP_DIR_UNUSABLE", staleStaging: unchecked });
  });
  assert.deepEqual(await readdir(backupDir), []);
});

test("#310 V2 e2e: a missing backup directory prints no sweep notice and the fresh import succeeds", async (t) => {
  const { dataDir, backupDir } = await backupFixture(t);
  await rmdir(backupDir);
  assert.deepEqual(await migrate(dataDir, "--dry-run"), { code: 0, stdout: `legacy-json import: would_import ${counts}\n`, stderr: "" });
  assert.deepEqual(await migrate(dataDir), {
    code: 0, stdout: `legacy-json import: imported ${counts}\n`, stderr: "",
  });
  assert.equal((await readdir(backupDir)).length, 1);
});
