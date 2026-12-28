// #250 end to end through the normal operator command, `npm run migrate:legacy-json`, on disposable synthetic
// fixtures. A run killed while it retains the sources, then a normal rerun: the committed ledger's hashes match the
// retained copies, #21 discovery reads only the directory the ledger names, and the command's output carries no
// fixture values. Real SQLite, real processes. Synthetic fixtures only (test/fixtures/legacy-json).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { discoverRetainedHistorySources } from "../lib/storage/legacyImport.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "test", "fixtures", "legacy-json");
const KILL = path.join(ROOT, "test", "helpers", "killDuringRetention.mjs");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const run = promisify(execFile);
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
function migrate(args, env) {
  return run(NPM, ["run", "--silent", "migrate:legacy-json", "--", ...args], { cwd: ROOT, timeout: 60000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, VET_EVAL_API_KEY: "", ...env } })
    .then(({ stdout, stderr }) => ({ code: 0, signal: null, stdout, stderr }),
      (error) => ({ code: error.code, signal: error.signal, stdout: error.stdout, stderr: error.stderr }));
}

test("#250 e2e AC1/AC2/AC3: an import killed during retention, then rerun, leaves ledger and retained copies agreeing", { timeout: 120000 }, async (t) => {
  const source = await tempDir(t, "vet-250-src-");
  await cp(FIXTURE, source, { recursive: true, filter: (src) => path.basename(src) !== "README.md" });
  await writeFile(path.join(source, "backups", "changes.1.jsonl"), `${JSON.stringify({ id: "c-250-older", type: "patient", recordId: "p-0001", at: "2026-01-01T00:00:00.000Z" })}\n`);
  const dataDir = await tempDir(t, "vet-250-dest-");
  const env = { VET_STORAGE: "sqlite", VET_DATA_DIR: dataDir, VET_CLINIC_ID: "synthetic-clinic" };
  const leaks = (text) => [source, dataDir, "Synthetic Biscuit", "Synthetic Pepper", "Example Owner", "synthetic-clinic"].filter((value) => text.includes(value));

  // 1. The operator's import dies while it writes the retained copies (no cleanup runs).
  const killed = await migrate(["--source", source, "--json"], { ...env, NODE_OPTIONS: `--import=${KILL}`, VET_TEST_KILL_RETAINING: "changes.jsonl" });
  assert.notEqual(killed.code, 0, "the killed run did not succeed");
  const backups = path.join(dataDir, "backups");
  assert.deepEqual((await readdir(backups)).filter((name) => name.startsWith("legacy-import-")), [], "no partial legacy-import-* directory");
  assert.deepEqual(await discoverRetainedHistorySources(backups), [], "#21 discovery finds nothing to read");

  // 2. A normal rerun imports once.
  const rerun = await migrate(["--source", source, "--json"], env);
  assert.equal(rerun.code, 0, rerun.stderr);
  const report = JSON.parse(rerun.stdout);
  assert.equal(report.outcome, "imported");
  assert.deepEqual(leaks(rerun.stdout + rerun.stderr), [], "the report carries no paths or fixture values");

  // 3. The committed ledger's hashes match the retained copies, which are the source bytes, and discovery reads only them.
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"), { readOnly: true });
  let ledger;
  try { ledger = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get().value); } finally { db.close(); }
  assert.deepEqual(ledger.sources, report.sources);
  assert.deepEqual((await readdir(backups)).filter((name) => name.startsWith("legacy-import-")), [ledger.retained]);
  for (const entry of ledger.sources) {
    const copy = await readFile(path.join(backups, ledger.retained, entry.name));
    const original = await readFile(path.join(source, entry.name === "patients.json" || entry.name === "visits.json" ? entry.name : path.join("backups", entry.name)));
    assert.equal(copy.length, entry.size, `${entry.name}: size`);
    assert.equal(sha(copy), entry.sha256, `${entry.name}: SHA-256`);
    assert.ok(copy.equals(original), `${entry.name}: the source bytes`);
  }
  assert.deepEqual((await discoverRetainedHistorySources(backups)).filter(({ kind }) => kind === "retained_change_log").map(({ label }) => label),
    ["changes.1.jsonl", "changes.jsonl"].map((name) => `backups/${ledger.retained}/${name}`));

  // 4. A rerun is a no-op, and a refused run's stderr stays value-free.
  const again = await migrate(["--source", source, "--json"], env);
  assert.equal(JSON.parse(again.stdout).outcome, "already_imported");
  const bad = await tempDir(t, "vet-250-bad-");
  await writeFile(path.join(bad, "patients.json"), '[{"id":"p-9","name":Synthetic Biscuit}]');
  const refused = await migrate(["--source", bad, "--json"], { ...env, VET_DATA_DIR: await tempDir(t, "vet-250-dest2-") });
  assert.equal(refused.code, 2);
  assert.deepEqual(JSON.parse(refused.stderr), { outcome: "refused", code: "SOURCE_INVALID" });
  assert.deepEqual(leaks(refused.stdout + refused.stderr).concat(refused.stderr.includes(bad) ? [bad] : []), []);
});
