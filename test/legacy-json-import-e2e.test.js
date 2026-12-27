// #209 DEP-04 end-to-end through the normal entry points: a spawned `node server.js` and the stdio MCP server start on
// an existing authority while legacy JSON files and a `.clinic-id` marker sit in the data directory, and a separate
// `npm run migrate:legacy-json` process imports a fresh volume that a restarted server then serves over HTTP.
// Real SQLite, real sockets. Synthetic fixtures only (test/fixtures/legacy-json).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createStore } from "../lib/store.js";
import { TOKENS, call, clinicEnv, machine } from "./helpers/audit-history.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "test", "fixtures", "legacy-json");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const run = promisify(execFile);
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const baseEnv = () => ({ PATH: process.env.PATH, HOME: process.env.HOME });
const storePaths = (dir) => ({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const copyLegacy = (into) => cp(FIXTURE, into, { recursive: true, filter: (src) => path.basename(src) !== "README.md" });
async function legacyHashes(dir) {
  const out = {};
  for (const name of ["patients.json", "visits.json", ".clinic-id", "backups/changes.jsonl"]) out[name] = sha(await readFile(path.join(dir, name)));
  return out;
}

// An existing clinic authority bound to "north" with one synthetic record, then the legacy files dropped beside it.
async function existingClinicWithLegacyFiles(t) {
  const dataDir = await tempDir(t, "vet-209-e2e-");
  const store = createStore(storePaths(dataDir));
  await store.bindClinic("north");
  await store.upsertPatient({ name: "Synthetic Existing", species: "cat" });
  await store.close();
  await copyLegacy(dataDir);
  return dataDir;
}

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(t, dataDir, clinicId = "north") {
  const port = await freePort();
  const env = devServerEnv({ ...baseEnv(), VET_DATA_DIR: dataDir, ...clinicEnv({ clinicId }), HOST: "127.0.0.1", PORT: String(port) });
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await once(child, "exit"); } };
  t.after(stop);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    child.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  return { base, stop, output: () => output, get: (route) => call(base, route, { headers: machine(TOKENS.read) }) };
}
const namesOf = (response) => {
  const body = JSON.parse(response.body);
  return (Array.isArray(body) ? body : body.patients).map((patient) => patient.name).sort();
};

function migrate(args, env = {}) {
  return run(NPM, ["run", "--silent", "migrate:legacy-json", "--", ...args], { cwd: ROOT, env: { ...baseEnv(), ...env } })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));
}

test("#209 e2e AC1: `node server.js` on an existing authority ignores legacy JSON files and a conflicting marker", { timeout: 60000 }, async (t) => {
  const dataDir = await existingClinicWithLegacyFiles(t);
  const before = await legacyHashes(dataDir);
  const server = await startServer(t, dataDir);
  const ready = await call(server.base, "/readyz");
  assert.equal(ready.status, 200, `readiness gates still pass: ${ready.body}`);
  const patients = await server.get("/api/patients");
  assert.equal(patients.status, 200, patients.body);
  assert.deepEqual(namesOf(patients), ["Synthetic Existing"], "only the database's records are served");
  await server.stop();
  assert.deepEqual(await legacyHashes(dataDir), before, "legacy files untouched");
  assert.equal(existsSync(path.join(dataDir, ".clinic-id.migrated")), false, "the marker is not consumed");
  assert.doesNotMatch(server.output(), /Synthetic Biscuit|Synthetic Pepper/);
});

test("#209 e2e AC1: the stdio MCP server starts on the same volume and lists only the database's records", { timeout: 60000 }, async (t) => {
  const dataDir = await existingClinicWithLegacyFiles(t);
  const before = await legacyHashes(dataDir);
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$)/.test(key)));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(ROOT, "agent-home/mcp/server.js")], cwd: ROOT, stderr: "pipe",
    env: { ...cleanEnv, VET_CLINIC_ID: "north", VET_DATA_DIR: dataDir, VET_MCP_INTEGRATION_ID: "mcp-209" },
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "legacy-json-e2e", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  const result = await client.callTool({ name: "list_patients", arguments: {} });
  const text = result.content.map((part) => part.text).join("");
  assert.equal(result.isError, undefined, `${text} ${stderr}`);
  assert.match(text, /Synthetic Existing/);
  assert.doesNotMatch(text, /Synthetic Biscuit|Synthetic Pepper/, "no legacy record reached MCP");
  await client.close();
  assert.deepEqual(await legacyHashes(dataDir), before);
});

test("#209 e2e AC1/AC2: `npm run migrate:legacy-json` imports a fresh volume once; a restarted server serves the records", { timeout: 120000 }, async (t) => {
  const source = await tempDir(t, "vet-209-src-");
  await copyLegacy(source);
  const dataDir = await tempDir(t, "vet-209-dest-");
  const env = { VET_DATA_DIR: dataDir, VET_CLINIC_ID: "synthetic-clinic" };
  const leaks = (text) => [source, dataDir, "Synthetic Biscuit", "Synthetic Pepper", "Example Owner", "synthetic-clinic"].filter((value) => text.includes(value));

  const usage = await migrate([], env);
  assert.equal(usage.code, 1, "usage error without --source");
  const dry = await migrate(["--source", source, "--dry-run"], env);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /would_import patients=2 visits=1 changes=1/);
  const imported = await migrate(["--source", source], env);
  assert.equal(imported.code, 0, imported.stderr);
  assert.match(imported.stdout, /^legacy-json import: imported patients=2 visits=1 changes=1/m);
  assert.deepEqual(leaks(imported.stdout + imported.stderr), [], "output names no path, record or clinic");

  for (let restart = 0; restart < 2; restart++) {
    const server = await startServer(t, dataDir, "synthetic-clinic");
    const patients = await server.get("/api/patients");
    assert.equal(patients.status, 200, patients.body);
    assert.deepEqual(namesOf(patients), ["Synthetic Biscuit", "Synthetic Pepper"], `served after start ${restart + 1}`);
    await server.stop();
  }

  const again = await migrate(["--source", source, "--json"], env);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).outcome, "already_imported");
  const mismatch = await migrate(["--source", source], { ...env, VET_CLINIC_ID: "north" });
  assert.equal(mismatch.code, 2, "a refusal exits 2");
  assert.match(mismatch.stderr, /refused \(CLINIC_MISMATCH\)/);
  assert.deepEqual(leaks(mismatch.stdout + mismatch.stderr), []);
});

test("#209 e2e AC2: clinic JSON is untracked and ignored; synthetic example input lives under test/fixtures", async () => {
  const tracked = (await run("git", ["ls-files", "agent-home/memory"], { cwd: ROOT })).stdout.trim();
  assert.equal(tracked, "", "nothing under agent-home/memory is tracked");
  for (const name of ["patients.json", "visits.json"]) {
    const { stdout } = await run("git", ["check-ignore", path.join("agent-home", "memory", name)], { cwd: ROOT });
    assert.equal(stdout.trim(), path.join("agent-home", "memory", name));
  }
  const fixtures = (await run("git", ["ls-files", "test/fixtures/legacy-json"], { cwd: ROOT })).stdout.trim().split("\n").sort();
  assert.deepEqual(fixtures, ["test/fixtures/legacy-json/.clinic-id", "test/fixtures/legacy-json/README.md",
    "test/fixtures/legacy-json/backups/changes.jsonl", "test/fixtures/legacy-json/patients.json", "test/fixtures/legacy-json/visits.json"]);
  const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts["migrate:legacy-json"], "node scripts/migrate-legacy-json.js");
});
