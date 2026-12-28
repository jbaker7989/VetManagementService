import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { call, clinicEnv, machine, ORIGIN, sha256 } from "./helpers/audit-history.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { throwawayPostgres } from "./helpers/exportFixtures.js";
import { availablePort, proxyRequest } from "./helpers/https-proxy.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { waitForReady } from "./helpers/readiness.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { createStore } from "../lib/store.js";
import { recordClinicalReport } from "../lib/eval/clinicalReport.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRELOAD = new URL("./helpers/fsWriteRecorder.js", import.meta.url).href;
const MODEL = { provider: "openai", id: "stub-failover" };
const CLINIC = "guard-clinic";
const decodeEvents = (body) => body.trim().split("\n").map((line) => JSON.parse(line));
const hasPG = Boolean(process.env.VET_PG_TEST_URL);

async function oidc(t, work) {
  const keyFile = path.join(work, "oidc-key.pem");
  const certFile = path.join(work, "oidc-cert.pem");
  const result = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", keyFile, "-out", certFile], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const tls = { key: await readFile(keyFile), cert: await readFile(certFile) };
  const provider = await startOidcProvider({ subject: "oidc|admin-1", tls });
  t.after(() => provider.close());
  return { ...provider, certFile, ca: tls.cert };
}

async function launch(work, env) {
  const child = spawn(process.execPath, ["--import", PRELOAD, path.join(ROOT, "server.js")], {
    cwd: work, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
  const exited = once(child, "close");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const [code] = await exited;
    assert.equal(code, 0, output);
  };
  const base = `http://127.0.0.1:${env.PORT}`;
  try {
    await waitForReady(async (signal) => {
      if (child.exitCode !== null) throw new Error(output);
      return fetch(`${base}/readyz`, { signal }).catch(() => ({ status: 0 }));
    }, { timeoutMs: 60_000 });
    return { base, stop };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    throw new Error(output, { cause: error });
  }
}

async function beginLogin(base) {
  const login = await call(base, "/auth/login");
  assert.equal(login.status, 302, login.body);
  const cookie = login.headers["set-cookie"].find((value) => value.startsWith("__Host-vet-oidc=")).split(";")[0];
  return { cookie, authorize: new URL(login.headers.location) };
}

async function completeLogin(base, provider, { cookie, authorize }) {
  const authorized = await proxyRequest(Number(authorize.port), provider.ca, authorize.pathname + authorize.search);
  assert.equal(authorized.status, 302);
  const callback = new URL(authorized.headers.location);
  const signedIn = await call(base, callback.pathname + callback.search, { headers: { Cookie: cookie } });
  assert.equal(signedIn.status, 302, signedIn.body);
  return {
    Cookie: signedIn.headers["set-cookie"].find((value) => value.startsWith("__Host-vet-staff=")).split(";")[0],
    Origin: ORIGIN, "X-Requested-With": "vet-agent", "Content-Type": "application/json",
  };
}

async function exercise(t, storage) {
  const work = await mkdtemp(path.join(os.tmpdir(), "vet-storage-http-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const dataDir = path.join(work, "clinic");
  const piDir = path.join(work, "pi");
  const log = path.join(work, "server-writes.ndjson");
  await Promise.all([mkdir(dataDir), mkdir(piDir)]);
  const db = storage === "postgres" ? await throwawayPostgres(t) : null;
  const provider = await oidc(t, work);
  const replay = await startStubProvider({ name: "storage-guard-replay" });
  t.after(() => replay.close());
  const port = await availablePort();
  const token = randomBytes(32).toString("hex");
  const env = {
    PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS,
    HOME: work, XDG_CONFIG_HOME: work, XDG_CACHE_HOME: work,
    ...clinicEnv({ clinicId: CLINIC, issuer: provider.issuer }), PORT: String(port),
    ...db?.env, VET_STORAGE: storage, ...(db && { VET_PG_SSL: "require" }),
    VET_MODE: "development", VET_DATA_DIR: dataDir, VET_FS_RECORD: log, PI_CODING_AGENT_DIR: piDir,
    NODE_EXTRA_CA_CERTS: provider.certFile, VET_AGENT_MODELS: `${MODEL.provider}/${MODEL.id}`,
    VET_API_CLIENTS: JSON.stringify([{ id: "guard-fixture", sha256: sha256(token), permissions: ["propose"] }]),
  };
  await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary: replay, failover: replay })));
  const fixtureStore = () => db ? db.store(dataDir) : createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
  const seed = fixtureStore();
  try {
    await seed.bindClinic(CLINIC);
    await recordClinicalReport({ store: seed, report: await passingClinicalReport(MODEL),
      actor: { type: "system", id: "clinical-eval", clinicId: CLINIC, role: null } });
  } finally {
    await seed.close();
  }
  const integration = { ...machine(token), "Content-Type": "application/json" };

  let server;
  try {
    server = await launch(work, env);
    const staff = await completeLogin(server.base, provider, await beginLogin(server.base));
    const request = async (route, { method = "GET", headers = staff, body, status = 200 } = {}) => {
      const response = await call(server.base, route, { method, headers, body });
      assert.equal(response.status, status, `${route}: ${response.body}`);
      return response.body;
    };
    const json = async (route, options) => JSON.parse(await request(route, options));
    const post = (route, body, options) => json(route, { method: "POST", body, ...options });
    const { sessionId } = await post("/api/session", {});
    assert.ok(sessionId);
    const proposal = async (tool, params) => (await post("/api/integrations/proposals", { tool, params }, { headers: integration, status: 202 })).id;
    const outcome = (id) => json(`/api/integrations/proposals/${id}`, { headers: integration });
    const approve = async (id) => assert.equal((await post(`/api/actions/${id}/approve`, { sessionId })).status, "approved");
    const patientProposal = await proposal("upsert_patient", { name: "Synthetic Juniper", species: "cat" });
    await approve(patientProposal);
    const [patient] = await json("/api/patients");
    assert.equal(patient.name, "Synthetic Juniper");
    const visitProposal = await proposal("upsert_visit", { patientId: patient.id, status: "checked-in" });
    await approve(visitProposal);
    assert.equal((await json("/api/visits"))[0]?.patientId, patient.id);

    replay.set({ type: "tool", name: "upsert_patient", arguments: { id: patient.id, name: "Synthetic Juniper Jr." },
      after: { type: "text", text: "The approved update is saved." } });
    // Keep the NDJSON response open until staff approves the actual tool call.
    const turn = request("/api/chat", { method: "POST", body: { sessionId, message: "Rename the patient to Synthetic Juniper Jr." } });
    turn.catch(() => {}); // a failed request is asserted when the turn is awaited below
    let pending;
    const deadline = Date.now() + 40_000;
    while (!pending && Date.now() < deadline) {
      [pending] = await json(`/api/actions?sessionId=${sessionId}`);
      if (!pending) await sleep(50);
    }
    assert.ok(pending, "the replay tool produced a pending approval");
    await approve(pending.id);
    const events = decodeEvents(await turn);
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(events.filter(({ type }) => type === "text").map(({ delta }) => delta).join(""), "The approved update is saved.");
    assert.equal((await json("/api/patients"))[0]?.name, "Synthetic Juniper Jr.");

    const upload = decodeEvents(await request("/api/upload", { method: "POST", body: {
      sessionId, filename: "synthetic.csv", content: "name,species\nSynthetic Pip,dog\n",
    } }));
    const pendingId = upload.find((event) => event.type === "preview")?.pendingId;
    assert.ok(pendingId, "intake preview awaits confirmation");
    const nextProposal = await proposal("upsert_patient", { id: patient.id, name: "Synthetic Juniper III" });
    const login = await beginLogin(server.base);
    await server.stop();
    server = await launch(work, env);
    await completeLogin(server.base, provider, login);
    assert.equal((await outcome(patientProposal)).status, "approved");
    assert.equal((await outcome(nextProposal)).status, "pending");
    assert.ok((await json(`/api/actions?sessionId=${sessionId}`)).some(({ id }) => id === nextProposal));
    await approve(nextProposal);
    assert.equal((await outcome(nextProposal)).status, "approved");
    const confirmed = decodeEvents(await request("/api/upload/confirm", { method: "POST", body: { sessionId, pendingId } }));
    assert.equal(confirmed.find((event) => event.type === "summary")?.created, 1);
    const patients = await json("/api/patients");
    assert.ok(patients.some(({ name }) => name === "Synthetic Juniper III"));
    assert.ok(patients.some(({ name }) => name === "Synthetic Pip"));
    await server.stop();
    server = null;

    const reopened = fixtureStore();
    try {
      const snapshots = await reopened.backups.listSnapshots();
      assert.ok(snapshots.some(({ trigger, patients, visits }) => trigger === "shutdown" && patients === 2 && visits === 1));
    } finally {
      await reopened.close();
    }
    return { log, dataDir };
  } finally {
    await server?.stop();
  }
}

for (const storage of ["sqlite", "postgres"]) {
  test(`Storage guard e2e (${storage})`, {
    timeout: 240_000, skip: storage === "postgres" && !hasPG && "set VET_PG_TEST_URL to a TLS-enabled PostgreSQL 16 fixture",
  }, async (t) => {
    let observed;
    await t.test("AC2 scripted session persists sign-in, approvals, intake and a shutdown snapshot", async () => {
      observed = await exercise(t, storage);
    });
    if (observed) {
      await t.test("AC1 recorded writes stay inside the storage policy", async () => {
        const { log, dataDir } = observed;
        const { readWriteRecords, findUnexpectedWrites, unexpectedPostgresDataFiles } = await import("../scripts/check-storage-writes.js");
        const records = await readWriteRecords(log);
        assert.ok(records.length, "the server preload recorded writes");
        const offending = [...new Set(findUnexpectedWrites(records, { storage, dataDir }).map(({ path }) => path))];
        // The only tolerated leftover is the #206 compatibility projection (scripts/check-storage-writes.js).
        const remaining = storage === "postgres" ? await unexpectedPostgresDataFiles(dataDir) : [];
        assert.deepEqual({ offending, remaining }, { offending: [], remaining: [] });
      });
    }
  });
}
