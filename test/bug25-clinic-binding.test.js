import { assertCatalogEnvelope } from "./helpers/catalog-contract.js";
// #25: a clinic-bound volume must never be served anonymously because VET_CLINIC_ID is missing or wrong.
// Unit (guard decision), real marker+SQLite reopen integration, in-process HTTP integration and a spawned
// `node server.js` end-to-end test. All fixtures are synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "../lib/store.js";
import { createApp } from "../server.js";
import { browserFetch } from "./helpers/app.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";
import { readLegacySource } from "../lib/storage/legacyImport.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Imported lazily so the HTTP/E2E reproductions report the real defect (200) before the module exists.
const loadGuard = () => import("../lib/clinicBindingGuard.js");

const PET = "Bound Synthetic Pet";
const ORIGIN = "https://clinic.test";
const READ_TOKEN = "bug25ReaderSynthetic_0123456789abcdefghij";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const API_CLIENTS = JSON.stringify([{ id: "reader", sha256: sha256(READ_TOKEN), permissions: ["read"] }]);
const clinicEnv = (clinicId) => ({
  HOST: "127.0.0.1", PORT: "3000", ALLOWED_ORIGINS: ORIGIN, VET_CLINIC_ID: clinicId,
  VET_OIDC_ISSUER: "https://issuer.test", VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff-1", id: "staff-1", role: "veterinarian" }]),
  VET_API_CLIENTS: API_CLIENTS,
});
// Generic refusals must not name either identity.
const NO_IDENTITIES = /north|south|clinic-id|\.clinic|sqlite/i;

async function volume({ patients = [{ id: "p-0001", name: PET, species: "cat", owner: { name: "Synthetic Owner" } }] } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-bug25-"));
  const dataDir = path.join(directory, "memory");
  await mkdir(dataDir);
  const paths = { patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") };
  await writeFile(paths.patientsPath, JSON.stringify(patients));
  await writeFile(paths.visitsPath, "[]");
  await importLegacyFixture(dataDir); // #209: seeded by the explicit import, never by startup
  const opened = [];
  return {
    dataDir, ...paths,
    marker: path.join(dataDir, ".clinic-id"),
    database: path.join(dataDir, "vetscribe.sqlite"),
    open() {
      const store = createStore(paths);
      opened.push(store);
      return store;
    },
    async bind(clinicId) {
      const store = createStore(paths);
      await store.bindClinic(clinicId);
      await store.close();
    },
    async close() {
      for (const store of opened) await store.close?.();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function call(base, route, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(route, base), { method, headers: { Host: "clinic.test", ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function serve(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    fetch: browserFetch(base),
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

// ---------------------------------------------------------------- unit: configuration/binding decision

const fakeStore = (binding) => ({ getClinicBinding: async () => (binding instanceof Error ? Promise.reject(binding) : binding) });

test("#25 unit: guard allows unbound local and matching clinics, refuses missing/mismatched configuration generically", async () => {
  const { assertClinicConfiguration, ClinicConfigurationError } = await loadGuard();
  const unbound = { markerClinicId: null, authorityClinicId: null, bound: false };
  const north = { markerClinicId: "north", authorityClinicId: "north", bound: true };

  // AC3: a genuinely unbound volume stays usable locally and can be bound by a configured deployment.
  await assertClinicConfiguration({ dataStore: fakeStore(unbound) });
  await assertClinicConfiguration({ dataStore: fakeStore(unbound), clinicId: null });
  await assertClinicConfiguration({ dataStore: fakeStore(unbound), clinicId: "north" });
  // AC2: the matching deployment proceeds.
  await assertClinicConfiguration({ dataStore: fakeStore(north), clinicId: "north" });
  // A half-written binding (marker or authority alone) is completed only by the matching clinic.
  await assertClinicConfiguration({ dataStore: fakeStore({ markerClinicId: "north", authorityClinicId: null, bound: true }), clinicId: "north" });
  await assertClinicConfiguration({ dataStore: fakeStore({ markerClinicId: null, authorityClinicId: "north", bound: true }), clinicId: "north" });

  const refused = [
    [north, null, "AC1 missing VET_CLINIC_ID on a bound volume"],
    [north, undefined, "AC1 omitted clinicId on a bound volume"],
    [north, "south", "AC1 mismatched clinic"],
    [{ markerClinicId: null, authorityClinicId: "north", bound: true }, null, "AC3 deleted marker must not erase the SQL binding"],
    [{ markerClinicId: "north", authorityClinicId: null, bound: true }, null, "AC3 marker alone still binds"],
    [{ markerClinicId: "north", authorityClinicId: null, bound: true }, "south", "marker-only mismatch"],
    [{ markerClinicId: null, authorityClinicId: "north", bound: true }, "south", "authority-only mismatch"],
    [{ markerClinicId: "north", authorityClinicId: "south", bound: true }, "north", "disagreeing identities"],
    [{ markerClinicId: null, authorityClinicId: null, bound: true }, null, "bound without identity is malformed"],
    [{ markerClinicId: "north", authorityClinicId: "north", bound: false }, null, "inconsistent bound flag"],
    [{ markerClinicId: "../north", authorityClinicId: null, bound: true }, "../north", "malformed identity"],
    [null, null, "malformed binding report"],
    [new Error("north marker unreadable at /data/.clinic-id"), null, "store refusal"],
  ];
  for (const [binding, clinicId, label] of refused) {
    await assert.rejects(
      assertClinicConfiguration({ dataStore: fakeStore(binding), ...(clinicId === undefined ? {} : { clinicId }) }),
      (error) => {
        assert.ok(error instanceof ClinicConfigurationError, label);
        assert.equal(error.code, "CLINIC_CONFIGURATION_UNAVAILABLE", label);
        assert.equal(error.status, 503, label);
        assert.doesNotMatch(error.message, NO_IDENTITIES, `${label}: no binding identifiers in the error`);
        return true;
      },
    );
  }

  // A malformed configured clinic, a store that can bind but cannot report, and a missing store all fail closed.
  await assert.rejects(assertClinicConfiguration({ dataStore: fakeStore(unbound), clinicId: "bad id!" }), ClinicConfigurationError);
  await assert.rejects(assertClinicConfiguration({ dataStore: { bindClinic: async () => {} } }), ClinicConfigurationError);
  await assert.rejects(assertClinicConfiguration({ dataStore: {}, clinicId: "north" }), ClinicConfigurationError);
  await assert.rejects(assertClinicConfiguration({}), ClinicConfigurationError);
  // A store with no clinic-binding concept at all (no bindClinic, no getClinicBinding) has nothing to protect locally.
  await assertClinicConfiguration({ dataStore: { listPatients: async () => [] } });
});

// ------------------------------------------------- integration: real marker + SQLite authority across reopen

test("#25 integration: getClinicBinding reports actual marker and SQLite identities across close/reopen", async (t) => {
  const vol = await volume();
  t.after(() => vol.close());
  const { assertClinicConfiguration } = await loadGuard();

  const fresh = vol.open();
  assert.deepEqual(await fresh.getClinicBinding(), { markerClinicId: null, authorityClinicId: null, bound: false });
  assert.equal(existsSync(vol.marker), false, "inspection never binds the volume");
  await assertClinicConfiguration({ dataStore: fresh, clinicId: null });
  await fresh.close();

  await vol.bind("north");
  const reopened = vol.open();
  assert.deepEqual(await reopened.getClinicBinding(), { markerClinicId: null, authorityClinicId: "north", bound: true });
  await assertClinicConfiguration({ dataStore: reopened, clinicId: "north" });
  await assert.rejects(assertClinicConfiguration({ dataStore: reopened, clinicId: null }), /unavailable/i);
  await assert.rejects(assertClinicConfiguration({ dataStore: reopened, clinicId: "south" }), /unavailable/i);
  await reopened.close();

  // Deleting the marker cannot erase the binding held by the SQL authority.
  await rm(vol.marker, { force: true });
  const markerless = vol.open();
  assert.deepEqual(await markerless.getClinicBinding(), { markerClinicId: null, authorityClinicId: "north", bound: true });
  await assert.rejects(assertClinicConfiguration({ dataStore: markerless, clinicId: null }), /unavailable/i);
  await markerless.close();

  // #209: a marker copied from another clinic no longer reaches the store: the SQL binding alone decides, and the
  // explicit import refuses the disagreement without naming either clinic.
  await writeFile(vol.marker, "south\n");
  const copied = vol.open();
  assert.deepEqual(await copied.getClinicBinding(), { markerClinicId: null, authorityClinicId: "north", bound: true });
  await assert.rejects(assertClinicConfiguration({ dataStore: copied, clinicId: "south" }), /unavailable/i);
  await assertClinicConfiguration({ dataStore: copied, clinicId: "north" });
  await assert.rejects(copied.importLegacyJson(await readLegacySource(vol.dataDir)), (error) => {
    assert.equal(error.code, "CLINIC_MISMATCH");
    assert.doesNotMatch(error.message, NO_IDENTITIES);
    return true;
  });
  await copied.close();

  // Malformed markers (bad identifier, empty, directory, symlink) are refused by the import's source reader; the
  // store ignores them and keeps the SQL binding.
  for (const corrupt of [
    async () => writeFile(vol.marker, "../../north\n"),
    async () => writeFile(vol.marker, "\n"),
    async () => { await mkdir(vol.marker); },
    async () => { await writeFile(path.join(vol.dataDir, "elsewhere"), "north\n"); await symlink(path.join(vol.dataDir, "elsewhere"), vol.marker); },
  ]) {
    await rm(vol.marker, { recursive: true, force: true });
    await corrupt();
    await assert.rejects(readLegacySource(vol.dataDir), { code: "CLINIC_BINDING_INVALID" });
    const store = vol.open();
    assert.equal((await store.getClinicBinding()).authorityClinicId, "north");
    await assertClinicConfiguration({ dataStore: store, clinicId: "north" });
    await store.close();
  }
});

test("#25/#209 integration: a malformed marker on a legacy volume is refused by the import before any authority exists", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-bug25-legacy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "patients.json"), JSON.stringify([{ id: "p-0001", name: PET, species: "cat" }]));
  await writeFile(path.join(directory, "visits.json"), "[]");
  await writeFile(path.join(directory, ".clinic-id"), "not a clinic\n");
  const { migrateLegacyJson } = await import("../scripts/migrate-legacy-json.js");
  await assert.rejects(migrateLegacyJson({ source: directory, dataDir: directory }, { env: { VET_STORAGE: "sqlite" } }), { code: "CLINIC_BINDING_INVALID" });
  assert.equal(existsSync(path.join(directory, "vetscribe.sqlite")), false, "no SQLite import happened under an unvalidated marker");
});

test("#25 integration: createApp on the retained bound volume blocks anonymous, machine and mismatched access", async (t) => {
  const vol = await volume();
  t.after(() => vol.close());
  await vol.bind("north");

  for (const [label, env, headers] of [
    ["anonymous local (VET_CLINIC_ID omitted)", {}, { "X-Requested-With": "vet-agent" }],
    ["machine without VET_CLINIC_ID", { VET_API_CLIENTS: API_CLIENTS }, { Authorization: `Bearer ${READ_TOKEN}`, Host: null }],
    ["mismatched clinic deployment", clinicEnv("south"), { Authorization: `Bearer ${READ_TOKEN}`, Origin: ORIGIN }],
  ]) {
    const store = vol.open();
    const running = await serve(createApp({ dataStore: store, env }));
    try {
      const patients = label.startsWith("anonymous")
        ? await (async () => { const r = await running.fetch("/api/patients"); return { status: r.status, body: await r.text() }; })()
        : await call(running.base, "/api/patients", { headers: { ...headers, ...(headers.Host === null ? { Host: new URL(running.base).host } : {}) } });
      assert.equal(patients.status, 503, `${label}: protected read must fail closed (bug #25 returned 200)`);
      assert.doesNotMatch(patients.body, new RegExp(`${PET}|Synthetic Owner|p-0001`), `${label}: no protected bytes`);
      assert.doesNotMatch(patients.body, NO_IDENTITIES, `${label}: generic error`);
      // Probes use the listen authority each deployment accepts (local: the loopback port; clinic: HOST:PORT).
      const probeHost = { headers: { Host: label.startsWith("mismatched") ? "127.0.0.1:3000" : new URL(running.base).host } };
      const ready = await call(running.base, "/readyz", probeHost);
      assert.equal(ready.status, 503, `${label}: readiness fails closed`);
      assertCatalogEnvelope(JSON.parse(ready.body), { status: "unavailable" }, true);
      const live = await call(running.base, "/livez", probeHost);
      assert.equal(live.status, 200, `${label}: liveness stays available`);
    } finally {
      await running.close();
      await store.close();
    }
  }
  const events = await vol.open().listAuditEvents({ limit: 10000 });
  assert.equal(events.filter(({ action }) => action === "patient_list_read").length, 0, "no disclosure event was committed");

  // AC2: the matching authenticated deployment still works for its machine identity.
  const store = vol.open();
  const matching = await serve(createApp({ dataStore: store, env: clinicEnv("north") }));
  t.after(() => matching.close());
  const ready = await call(matching.base, "/readyz", { headers: { Host: "127.0.0.1:3000" } });
  assert.equal(ready.status, 200);
  const read = await call(matching.base, "/api/patients", { headers: { Authorization: `Bearer ${READ_TOKEN}`, Origin: ORIGIN } });
  assert.equal(read.status, 200);
  assert.match(read.body, new RegExp(PET));
  const staff = await call(matching.base, "/api/patients", { headers: { Origin: ORIGIN, "X-Requested-With": "vet-agent" } });
  assert.equal(staff.status, 401, "OIDC still requires staff login (not 503) on the matching deployment");
});

// ---------------------------------------------------- end to end: spawned `node server.js` on real volumes

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(dataDir, extraEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(port), ...extraEnv }),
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
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    fetch: browserFetch(url),
    output: () => output,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      await once(child, "exit");
    },
  };
}

test("#25 e2e: node server.js without VET_CLINIC_ID on a bound volume returns 503 with no records; unbound local stays 200", async (t) => {
  const bound = await volume();
  const unbound = await volume({ patients: [{ id: "p-0001", name: "Local Synthetic Pet", species: "dog" }] });
  t.after(async () => { await bound.close(); await unbound.close(); });
  await bound.bind("north");

  const server = await startServer(bound.dataDir);
  t.after(() => server.stop());
  const patients = await server.fetch("/api/patients");
  const body = await patients.text();
  assert.equal(patients.status, 503, `anonymous GET /api/patients on a north-bound volume must fail closed (bug #25: 200 ${body.slice(0, 40)})`);
  assert.doesNotMatch(body, new RegExp(`${PET}|Synthetic Owner|p-0001`), "no protected bytes");
  assert.doesNotMatch(body, NO_IDENTITIES);
  for (const route of ["/readyz", "/health"]) {
    const response = await fetch(`${server.url}${route}`);
    assert.equal(response.status, 503, `${route} fails closed`);
    assertCatalogEnvelope(await response.json(), { status: "unavailable" }, true);
  }
  assert.equal((await fetch(`${server.url}/livez`)).status, 200, "liveness stays available");
  assert.doesNotMatch(server.output(), new RegExp(`${PET}|Synthetic Owner|north`), "process output names no records or clinic");
  await server.stop();
  assert.equal((await bound.open().getClinicBinding()).authorityClinicId, "north", "the database binding is retained, never reassigned");
  assert.equal(existsSync(bound.marker), false);

  const local = await startServer(unbound.dataDir);
  t.after(() => local.stop());
  assert.equal((await fetch(`${local.url}/readyz`)).status, 200, "a genuinely unbound local volume is ready");
  const localPatients = await local.fetch("/api/patients");
  assert.equal(localPatients.status, 200, "local anonymous use is preserved");
  assert.match(await localPatients.text(), /Local Synthetic Pet/);
  assert.equal(existsSync(unbound.marker), false, "local anonymous mode never binds the volume");
});
