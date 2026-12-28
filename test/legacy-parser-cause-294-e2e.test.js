// #294 end to end. 1. The normal operator command, `npm run migrate:legacy-json`, on bad synthetic sources: stdout
// and stderr carry no fixture value and it exits 2 (refused, SOURCE_INVALID), as documented in its usage text.
// 2. A separate Node process that reads a bad source and does not catch the error: Node prints the uncaught error with
// util.inspect (causes included) on stderr, and that print holds no source text either. Real processes, real files,
// real SQLite destination. Synthetic data only: the canary "Zq7x" stands in for a patient value.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const run = promisify(execFile);
const CANARY = "Zq7x";
const baseEnv = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, VET_EVAL_API_KEY: "" });
const settle = (promise) => promise.then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
  (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function badSource(t, name, text) {
  const directory = await tempDir(t, "vet-294-e2e-src-");
  await mkdir(path.join(directory, "backups"));
  // A valid patients.json so a bad change log is the only refusal reason.
  if (name !== "patients.json") await writeFile(path.join(directory, "patients.json"), '[{"id":"p-1","name":"Synthetic Biscuit"}]');
  await writeFile(path.join(directory, name), text);
  return directory;
}
const SOURCES = {
  "patients.json": `[{"id":"p-1","name":${CANARY}}]`,
  "visits.json": `[{"id":"v-1","notes":${CANARY}}]`,
  "backups/changes.jsonl": `{"id":"c-1"}\n{"id":"c-2","note":${CANARY}}\n`,
};
const leaks = (text, extra) => [CANARY, "Synthetic Biscuit", ...extra].filter((value) => text.includes(value));

test("#294 e2e AC1/AC2: the migrate command refuses bad JSON with a closed code and no source text", { timeout: 120000 }, async (t) => {
  for (const [name, text] of Object.entries(SOURCES)) {
    const source = await badSource(t, name, text);
    const dataDir = await tempDir(t, "vet-294-e2e-dest-");
    const env = { ...baseEnv(), VET_STORAGE: "sqlite", VET_DATA_DIR: dataDir, VET_CLINIC_ID: "synthetic-clinic" };
    for (const flags of [["--json"], [], ["--dry-run", "--json"]]) {
      const result = await settle(run(NPM, ["run", "--silent", "migrate:legacy-json", "--", "--source", source, ...flags], { cwd: ROOT, env, timeout: 60000 }));
      const label = `${name} ${flags.join(" ")}`;
      assert.equal(result.code, 2, `${label}: exit 2 (refused)\n${result.stderr}`);
      assert.equal(result.stdout, "", label);
      if (flags.includes("--json")) assert.deepEqual(JSON.parse(result.stderr), { outcome: "refused", code: "SOURCE_INVALID" }, label);
      else assert.match(result.stderr, /refused \(SOURCE_INVALID\)/, label);
      assert.deepEqual(leaks(result.stdout + result.stderr, [source, dataDir, "synthetic-clinic"]), [], label);
    }
  }
});

test("#294 e2e AC2: an uncaught legacy refusal printed by Node holds no source text", { timeout: 60000 }, async (t) => {
  const reader = pathToFileURL(path.join(ROOT, "lib", "storage", "legacyImport.js")).href;
  for (const [name, text] of Object.entries(SOURCES)) {
    const source = await badSource(t, name, text);
    const script = `import { readLegacySource } from ${JSON.stringify(reader)}; await readLegacySource(process.argv[1]);`;
    const result = await settle(run(process.execPath, ["--input-type=module", "-e", script, source], { cwd: ROOT, env: baseEnv(), timeout: 30000 }));
    assert.equal(result.code, 1, `${name}: the uncaught refusal exits 1`);
    assert.match(result.stderr, /LEGACY_INVALID/, `${name}: Node printed the error`);
    assert.deepEqual(leaks(result.stdout + result.stderr, []), [], `${name}: ${result.stderr}`);
    assert.doesNotMatch(result.stderr, /is not valid JSON|Unexpected token/, name);
  }
});
