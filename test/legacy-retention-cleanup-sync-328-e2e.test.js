import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = fileURLToPath(new URL("./fixtures/legacy-json", import.meta.url));
const preload = new URL("./helpers/legacyRetentionCleanupFaults.mjs", import.meta.url).href;
const run = promisify(execFile);
const warning = "a retained copy may remain; see the runbook";
const sweepNotice = "legacy import: could not check for stale staging directories";

async function setup(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vet-328-e2e-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const backupDir = path.join(dataDir, "backups");
  const env = { PATH: process.env.PATH, VET_STORAGE: "sqlite", VET_DATA_DIR: dataDir,
    VET_CLINIC_ID: "synthetic-clinic", VET_EVAL_API_KEY: "" };
  async function migrate({ fault, json = false } = {}) {
    const args = ["run", "--silent", "migrate:legacy-json", "--", "--source", source];
    if (json) args.push("--json");
    const injection = fault ? { NODE_OPTIONS: `--import=${preload}`, VET_TEST_LEGACY_RETENTION_CLEANUP: fault,
      VET_TEST_LEGACY_SOURCE: source } : {};
    return run(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: root, timeout: 30_000, env: { ...env, ...injection } })
      .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
  }
  function retainedByLedger() {
    const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get();
      return JSON.parse(row.value).retained ?? null;
    } finally { db.close(); }
  }
  return { backupDir, migrate, retainedByLedger };
}

test("#328 E1 AC1–AC3: the CLI reports failed cleanup sync in text and JSON, then a restart sweeps stale staging", async (t) => {
  const { backupDir, migrate, retainedByLedger } = await setup(t);
  for (const json of [false, true]) {
    const failed = await migrate({ fault: "sync", json });
    const stderr = json ? JSON.stringify({ outcome: "failed", code: "EIO", retentionCleanup: warning })
      : `legacy-json import: failed (EIO)\nlegacy-json import: ${warning}\n${sweepNotice}`;
    assert.equal(failed.code, 1);
    assert.equal(failed.stdout, "");
    assert.equal(failed.stderr.trim(), stderr);
    assert.equal(retainedByLedger(), null);
    assert.deepEqual(await readdir(backupDir), []);
  }

  const stale = path.join(backupDir, ".legacy-import-staging-old");
  const young = path.join(backupDir, ".legacy-import-staging-young");
  await mkdir(stale);
  await mkdir(young);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(stale, old, old);
  const retry = await migrate({ json: true });
  assert.equal(retry.code, 0, retry.stderr);
  const report = JSON.parse(retry.stdout);
  assert.equal(report.outcome, "imported");
  assert.deepEqual(report.staleStaging, { found: 1, removed: 1, minAgeMs: 3600000 });
  assert.deepEqual((await readdir(backupDir)).sort(), [path.basename(young), retainedByLedger()].sort());
});

test("#328 E2 AC2/AC3: failure to remove the duplicate attempt's copy exits nonzero after the competing import succeeds", async (t) => {
  const { backupDir, migrate, retainedByLedger } = await setup(t);
  const failed = await migrate({ fault: "remove" });
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, "");
  assert.equal(failed.stderr.trim(), `legacy-json import: failed (LEGACY_RETENTION_CLEANUP_FAILED)\nlegacy-json import: ${warning}\n${sweepNotice}`);
  const winner = retainedByLedger();
  const names = (await readdir(backupDir)).sort();
  assert.equal(names.length, 2);
  assert.ok(names.includes(winner));

  const retry = await migrate();
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(retry.stdout.trim(), "legacy-json import: already_imported patients=2 visits=1 changes=1");
  assert.equal(retainedByLedger(), winner);
  assert.deepEqual((await readdir(backupDir)).sort(), names, "the retry preserves the winner and does not add another copy");
});
