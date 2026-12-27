import { waitForReady } from "./helpers/readiness.js";
import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
// Bug #23: duplicate stored identifiers make lookup and mutation ambiguous.
// Three levels: validator unit, real file-backed store integration, real `node server.js` HTTP end to end.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { validateStoredCollection } from "../lib/storedRecords.js";
import { createStore } from "../lib/store.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Synthetic fixtures only.
const duplicatePatients = [
  { id: "p-0001", name: "Alpha", species: "dog", owner: { name: "Synthetic Owner A" } },
  { id: "p-0002", name: "Gamma", species: "cat" },
  { id: "p-0001", name: "Beta", species: "dog", owner: { name: "Synthetic Owner B" } },
];
const duplicateVisits = [
  { id: "v-0001", patientId: "p-0001", reasonForVisit: "synthetic check" },
  { id: "v-0001", patientId: "p-0002", reasonForVisit: "synthetic recheck" },
];
const uniquePatients = [
  { id: "p-0001", name: "Alpha", species: "dog" },
  { id: "p-0002", name: "Beta", species: "dog" },
];

async function legacyDataDir({ patients, visits }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-dup-ids-"));
  const patientsPath = path.join(directory, "patients.json");
  const visitsPath = path.join(directory, "visits.json");
  await writeFile(patientsPath, JSON.stringify(patients, null, 2));
  await writeFile(visitsPath, JSON.stringify(visits, null, 2));
  return { directory, patientsPath, visitsPath };
}

test("#23 unit: validator rejects duplicate patient and visit IDs, keeps unique legacy and cross-collection IDs", () => {
  // Defect reproduction from the issue.
  assert.throws(
    () => validateStoredCollection("patients", [{ id: "p-0001", name: "Alpha" }, { id: "p-0001", name: "Beta" }]),
    /Invalid patients collection/,
  );
  assert.throws(() => validateStoredCollection("patients", duplicatePatients), /Invalid patients collection/);
  assert.throws(() => validateStoredCollection("visits", duplicateVisits), /Invalid visits collection/);
  // Non-adjacent duplicates and prototype-like keys are still detected.
  assert.throws(() => validateStoredCollection("visits", [{ id: "constructor" }, { id: "v-2" }, { id: "constructor" }]), /Invalid visits collection/);
  // #21 / cycle 1 R-3: "__proto__" is not audit-referenceable, so it is now refused before the duplicate
  // check (still rejected, value-free); the prototype-like duplicate case above keeps #23 coverage.
  assert.throws(() => validateStoredCollection("visits", [{ id: "__proto__" }, { id: "v-2" }, { id: "__proto__" }]), /Invalid visits record identifier/);

  // Error text never echoes stored values.
  try {
    validateStoredCollection("patients", duplicatePatients);
  } catch (error) {
    assert.doesNotMatch(error.message, /p-0001|Alpha|Beta|Synthetic/);
  }

  // Supported legacy shapes with unique IDs remain valid, including formats nextId does not generate.
  assert.equal(validateStoredCollection("patients", [{ id: "p1" }, { id: "p-0002", extra: true }, { id: "legacy-ABC" }]), true);
  assert.equal(validateStoredCollection("visits", [{ id: "v-1", patientId: "p1" }, { id: "v-2" }]), true);
  // Exact-match lookup semantics: case or spacing variants are distinct, not ambiguous.
  assert.equal(validateStoredCollection("patients", [{ id: "p-0001" }, { id: "P-0001" }]), true);
  // Collections are validated independently; the same ID in patients and visits is not a conflict.
  assert.equal(validateStoredCollection("patients", [{ id: "x-1" }]), true);
  assert.equal(validateStoredCollection("visits", [{ id: "x-1", patientId: "x-1" }]), true);
});

// #209: startup no longer reads the legacy files, so the explicit import is where duplicates are refused.
test("#23/#209 integration: the legacy import refuses duplicates without changing data or creating anything, then imports after repair", async (t) => {
  for (const [label, seed] of [
    ["patients", { patients: duplicatePatients, visits: [] }],
    ["visits", { patients: uniquePatients, visits: duplicateVisits }],
  ]) {
    await t.test(`duplicate ${label}`, async () => {
      const dir = await legacyDataDir(seed);
      try {
        const before = [await readFile(dir.patientsPath), await readFile(dir.visitsPath)];
        await assert.rejects(migrateLegacyJson({ source: dir.directory, dataDir: dir.directory }, { env: { VET_STORAGE: "sqlite" } }),
          (error) => error.code === "LEGACY_INVALID" && new RegExp(`Invalid ${label} collection`).test(error.message) && !/Alpha|Beta|p-0001/.test(error.message));
        assert.deepEqual([await readFile(dir.patientsPath), await readFile(dir.visitsPath)], before, "retained data must be unchanged");
        assert.deepEqual((await readdir(dir.directory)).sort(), ["patients.json", "visits.json"], "no database, snapshot or temp file is written");

        // Operator repair: remove the ambiguous row; the import then succeeds and the store is ready.
        const repaired = label === "patients" ? duplicatePatients.slice(0, 2) : duplicateVisits.slice(0, 1);
        await writeFile(label === "patients" ? dir.patientsPath : dir.visitsPath, JSON.stringify(repaired));
        assert.equal((await migrateLegacyJson({ source: dir.directory, dataDir: dir.directory }, { env: { VET_STORAGE: "sqlite" } })).outcome, "imported");
        const store = createStore({ patientsPath: dir.patientsPath, visitsPath: dir.visitsPath });
        try { await store.checkReady(); } finally { await store.close(); }
      } finally {
        await rm(dir.directory, { recursive: true, force: true });
      }
    });
  }
});

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(dataDir) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(port) }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    child.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  return {
    url: `http://127.0.0.1:${port}`,
    output: () => output,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill("SIGKILL");
      await once(child, "exit");
    },
  };
}

test("#23/#209 e2e: npm run migrate:legacy-json refuses duplicate IDs (exit 2, value-free); the repaired import is served by node server.js", async (t) => {
  const dir = await legacyDataDir({ patients: duplicatePatients, visits: [] });
  t.after(() => rm(dir.directory, { recursive: true, force: true }));
  const migrate = () => new Promise((resolve) => {
    execFile("npm", ["run", "--silent", "migrate:legacy-json", "--", "--source", dir.directory, "--data-dir", dir.directory],
      { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
  const refused = await migrate();
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /refused \(SOURCE_INVALID\)/);
  assert.doesNotMatch(refused.stdout + refused.stderr, /p-0001|Alpha|Beta|Synthetic|vet-dup-ids/, "no stored values or paths");
  assert.equal(existsSync(path.join(dir.directory, "vetscribe.sqlite")), false);

  await writeFile(dir.patientsPath, JSON.stringify(duplicatePatients.slice(0, 2)));
  const imported = await migrate();
  assert.equal(imported.code, 0, imported.stderr);
  const server = await startServer(dir.directory);
  t.after(() => server.stop());
  const probe = async (route, signal) => {
    const response = await fetch(`${server.url}${route}`, { signal });
    return { status: response.status, body: await response.text() };
  };
  assert.deepEqual(await probe("/livez"), { status: 200, body: JSON.stringify({ status: "ok" }) });
  for (const route of ["/readyz", "/health"]) {
    const result = await waitForReady(signal => probe(route, signal));
    assert.equal(result.status, 200, `${route} ready on the imported clinic`);
    assertCatalogEnvelope(JSON.parse(result.body), { status: "ok" }, true);
  }
  assert.doesNotMatch(server.output(), /p-0001|Synthetic Owner/, "process output must not leak stored values");
});
