// #188 OBS-03 end-to-end: a real local evaluation stack. A spawned `node server.js` (metrics on, two stub model
// providers on 127.0.0.1, synthetic clinic data) and a spawned `node scripts/ops-probe.js` (readiness, the existing
// `scripts/restore.js verify` command, a certificate file and a credential inventory) are scraped by a real
// Prometheus 3.5 server running the actual rule files, with only their `for:` durations shortened (C12; asserted).
// Faults: an overdue approval, failed streamed chat turns with every model provider down (HTTP 200 streams), a failing
// audit/datastore verification, a certificate and a credential about to expire. The expected alerts fire; after
// recovery (the proposal expires, verification passes, the certificate and credential are renewed and the providers
// return) they resolve. Burn alert resolution over its windows is proven by the promtool unit tests.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createDurableState } from "../lib/durableState.js";
import { AUTHORITY_FILE } from "../lib/store.js";
import { createTempStore } from "./helpers/app.js";
import { sha256 } from "./helpers/audit-history.js";
import { devServerEnv } from "./helpers/serverEnv.js";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";
import { ROOT, SCRAPE_HOST, eventually, prometheusConfig, prometheusTools, startPrometheus } from "./helpers/prometheus.js";

const tools = prometheusTools();
const openssl = spawnSync("openssl", ["version"], { encoding: "utf8" }).status === 0;
const RULE_FILES = ["vetscribe-slo.rules.yml", "vetscribe-ops.rules.yml"];
const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const SYNTHETIC = ["SYN-PATIENT-7781", "Rex Syntheticus", "owner-syn-5512", "555-0199", "syn-session-4410"];
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PI_|OPENAI_|OPENROUTER_|ALLOWED_)/.test(key)));
const readNdjson = (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function spawnProcess(t, args, { env, cwd, ready }) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const state = { output: "" };
  child.stdout.on("data", (chunk) => { state.output += chunk; });
  child.stderr.on("data", (chunk) => { state.output += chunk; });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await once(child, "exit"); } });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${args[0]} did not start: ${state.output}`)), 20_000);
    child.stdout.on("data", () => { if (ready.test(state.output)) { clearTimeout(timer); resolve(state); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`${args[0]} exited ${code}: ${state.output}`)); });
  });
}

const certificate = (dir, name, days) => {
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", path.join(dir, `${name}.key`),
    "-out", path.join(dir, `${name}.pem`), "-subj", "/CN=synthetic.invalid", "-days", String(days)], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return path.join(dir, `${name}.pem`);
};

// C12: the real rule files with only `for:` shortened. Everything else is byte-identical.
export function compressFor(text) {
  const compressed = text.replace(/^(\s+)for: \S+$/gm, "$1for: 0s");
  const before = text.split("\n");
  const after = compressed.split("\n");
  assert.equal(after.length, before.length);
  after.forEach((line, index) => { if (line !== before[index]) assert.match(before[index], /^\s+for: \S+$/); });
  return compressed;
}

test("OBS-03 e2e: synthetic app and probe metrics drive the real rules into firing and back to resolved",
  { skip: tools.skip ?? tools.serverSkip ?? (openssl ? false : "openssl is needed for synthetic certificates"), timeout: 300_000 }, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "vet-188-e2e-"));
    t.after(() => rm(directory, { recursive: true, force: true }));

    // Synthetic clinic with a proposal made two hours ago that expires about 75 s from now (then the queue is empty).
    const temp = await createTempStore({ patients: [{ id: "SYN-PATIENT-7781", name: "Rex Syntheticus", species: "dog", owner: { name: "owner-syn-5512", phone: "555-0199" } }] });
    const memory = path.dirname(temp.patientsPath);
    await createDurableState({ authority: temp.store.authority }).put("pending_approvals", { id: "syn-proposal-1", owner: "syn-session-4410", ttlMs: 75_000,
      data: { tool: "upsert_patient", params: { id: "SYN-PATIENT-7781", weightKg: 31 }, proposedAt: Date.now() - 2 * 3600_000 } });
    await temp.store.snapshot("scheduled");
    await temp.store.close?.();

    // Verification fixtures for the existing restore verify command: a broken volume now, a healthy copy for recovery.
    const healthy = await createTempStore({ patients: [] });
    await healthy.store.snapshot("scheduled"); // a store that never wrote has no database file yet
    await healthy.store.close?.();
    const verifyDir = path.join(directory, "verify-volume");
    await mkdir(verifyDir);
    await writeFile(path.join(verifyDir, AUTHORITY_FILE), "not a database: synthetic corruption\n".repeat(64));

    // Two stub model providers, the failover's clinical report recorded through the trusted CLI.
    const piDir = path.join(directory, "pi");
    await mkdir(piDir);
    let primary = await startStubProvider({ name: "primary", mode: { type: "text", text: "Primary answer." } });
    let failover = await startStubProvider({ name: "failover", mode: { type: "text", text: "Failover answer." } });
    t.after(async () => { await primary.close(); await failover.close(); });
    await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary, failover })));

    const appPort = await freePort();
    const probePort = await freePort();
    const url = `http://127.0.0.1:${appPort}`;
    const env = devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(appPort), SHUTDOWN_TIMEOUT_MS: "5000",
      ALLOWED_ORIGINS: `${url},http://${SCRAPE_HOST}:${appPort}`, PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openrouter/stub/primary,openai/stub-failover",
      VET_AGENT_STALL_TIMEOUT_MS: "2000", VET_METRICS_ENABLED: "true",
      VET_API_CLIENTS: JSON.stringify([{ id: "scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"] }]) });
    const reportFile = path.join(directory, "clinical-report.json");
    await writeFile(reportFile, JSON.stringify(await passingClinicalReport({ provider: "openai", id: "stub-failover" }), null, 2));
    const recorded = spawnSync(process.execPath, [path.join(ROOT, "scripts/eval-record.js"), "--suite", "clinical", reportFile], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(recorded.status, 0, `${recorded.stdout}\n${recorded.stderr}`);

    // Probe inputs: a certificate expiring in a day and a credential expiring in two (from the operator inventory).
    const certDir = path.join(directory, "certs");
    await mkdir(certDir);
    const certFile = certificate(certDir, "public", 1);
    const inventory = path.join(directory, "credentials.json");
    const credentials = (days) => writeFile(inventory, JSON.stringify({ inventoryFormat: 1,
      credentials: [{ credential: "oidc-client-secret", expiresAt: new Date(Date.now() + days * 86400_000).toISOString() }] }));
    await credentials(2);
    const probeConfig = path.join(directory, "probe.json");
    await writeFile(probeConfig, JSON.stringify({ configFormat: 1,
      http: [{ target: "readyz", url: `${url}/readyz`, intervalSeconds: 5 }],
      checks: [{ check: "audit_chain", argv: [process.execPath, path.join(ROOT, "scripts/restore.js"), "verify", "--data-dir", verifyDir], intervalSeconds: 5, timeoutMs: 20_000 }],
      certificates: [{ certificate: "public", file: certFile }],
      credentialInventory: inventory, inventoryIntervalSeconds: 5 }));

    // Prometheus first (its targets come up as the processes start), then the app and the probe.
    const files = Object.fromEntries(await Promise.all(RULE_FILES.map(async (file) => [file, compressFor(await readFile(path.join(ROOT, "deploy/prometheus/rules", file), "utf8"))])));
    const prometheus = await startPrometheus(t, { ...files, "prometheus.yml": prometheusConfig({ token: METRICS_TOKEN, ruleFiles: RULE_FILES,
      app: [`${SCRAPE_HOST}:${appPort}`], probe: [`${SCRAPE_HOST}:${probePort}`] }) });
    const server = await spawnProcess(t, [path.join(ROOT, "server.js")], { cwd: directory, env, ready: /running at/ });
    const probe = await spawnProcess(t, [path.join(ROOT, "scripts/ops-probe.js"), "--config", probeConfig, "--listen", `127.0.0.1:${probePort}`],
      { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME }, ready: /ops probe listening/ });

    // On failure: the inputs behind each expected alert (values only; no synthetic identifiers are in these series).
    const diagnose = async () => (await Promise.all(["vet_agent_turns_total", "vet_model_available", "vet_approval_queue_oldest_age_seconds", "vet_approval_queue_depth",
      "vetscribe:availability_error_ratio:rate5m", "vetscribe:availability_error_ratio:rate1h", "vetscribe:sli_requests:increase1h", 'vet_metrics_source_up{job="vetscribe"}']
      .map(async (expr) => `${expr} = ${JSON.stringify((await prometheus.query(expr)).map((r) => [r.metric, r.value[1]]))}`))).join("\n");
    const firing = async () => new Set((await prometheus.alerts()).filter((alert) => alert.state === "firing").map((alert) => alert.labels.alertname));
    // Each expected alert must be seen firing; they need not all fire at the same instant.
    const seen = new Set();
    const waitFiring = (names, message) => eventually(async () => { const now = await firing(); for (const name of now) seen.add(name); return names.every((name) => seen.has(name)) && now; },
      { timeoutMs: 90_000, intervalMs: 1000, message }).catch(async (error) => { throw new Error(`${error.message}\nfiring: ${[...await firing()]}\n${await diagnose()}`); });
    const waitResolved = (names, message) => eventually(async () => { const now = await firing(); return names.every((name) => !now.has(name)) && now; },
      { timeoutMs: 120_000, intervalMs: 1000, message }).catch(async (error) => { throw new Error(`${error.message}\nfiring: ${[...await firing()]}\n${probe.output.slice(-1500)}`); });

    const headers = { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
    const api = async (route, { method = "GET", body } = {}) => {
      const response = await fetch(`${url}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, text: await response.text() };
    };
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // One request and one served turn before the first scrape, so their series exist and later traffic is an increase.
    assert.equal((await api("/api/patients")).status, 200);
    const { sessionId } = JSON.parse((await api("/api/session", { method: "POST", body: {} })).text);
    const chat = async (message) => api("/api/chat", { method: "POST", body: { sessionId, message } });
    const served = await chat("Hello");
    assert.equal(served.status, 200);
    assert.equal(readNdjson(served.text).at(-1).type, "done");
    await eventually(async () => (await prometheus.targets()).filter((target) => target.health === "up").length === 2, { message: "app and probe scraped", timeoutMs: 60_000 });
    await pause(2000);

    // Ordinary traffic spread over a few scrapes (enough for the burn floor), then chat with every model provider down:
    // HTTP 200 streams that end in the provider-unavailable error event.
    for (let batch = 0; batch < 4; batch++) {
      for (let i = 0; i < 40; i++) assert.equal((await api("/api/patients")).status, 200);
      await pause(1500);
    }
    await primary.close();
    await failover.close();
    for (let i = 0; i < 6; i++) {
      const down = await chat(`Anyone there ${i}?`);
      assert.equal(down.status, 200, "a failed streamed turn still answers HTTP 200");
      assert.equal(readNdjson(down.text).at(-1).type, "error");
    }

    const expected = ["VetScribeAvailabilityBurnFast", "VetScribeAgentTurnsFailing", "VetScribeModelsUnavailable", "VetScribeApprovalsOverdue",
      "VetScribeAuditChainVerificationFailed", "VetScribeTlsCertificateExpiringCritical", "VetScribeCredentialExpiringCritical"];
    await waitFiring(expected, "the fault alerts firing");
    const fired = seen;
    for (const quiet of ["VetScribeMetricsAbsent", "VetScribeSyntheticProbeFailing", "VetScribeProbeInventoryInvalid", "VetScribeApprovalsOverdueCritical"]) {
      assert.ok(!fired.has(quiet), `${quiet} does not fire while the app and probe answer`);
    }
    const scraped = await (await fetch(`${url}/api/metrics`, { headers: { Authorization: `Bearer ${METRICS_TOKEN}` } })).text();
    assert.match(scraped, /^vet_agent_turns_total\{source="chat",outcome="provider_unavailable"\} [1-9]/m);
    assert.match(scraped, /^vet_model_available 0$/m);
    const probeText = await (await fetch(`http://127.0.0.1:${probePort}/metrics`)).text();
    for (const text of [scraped, probeText]) for (const value of SYNTHETIC) assert.ok(!text.includes(value), `exposition leaked ${value}`);
    assert.ok(!probeText.includes(verifyDir) && !probeText.includes(certDir), "no paths or argv in probe labels or values");

    // Recovery: providers return at the same address, verification passes, the certificate and credential are renewed;
    // the proposal reaches its expiry and leaves the queue.
    primary = await startStubProvider({ name: "primary", mode: { type: "text", text: "Primary answer." }, port: primary.port });
    failover = await startStubProvider({ name: "failover", mode: { type: "text", text: "Failover answer." }, port: failover.port });
    for (const file of await readdir(path.dirname(healthy.patientsPath))) {
      if (file.startsWith(AUTHORITY_FILE)) await copyFile(path.join(path.dirname(healthy.patientsPath), file), path.join(verifyDir, file));
    }
    await copyFile(path.join(ROOT, "test/fixtures/obs03/synthetic-public-cert.pem"), certFile);
    await credentials(365);
    // A breaker closes only after a trial call succeeds (after its 15 s backoff): staff use, here a retried chat.
    const answered = await eventually(async () => { const events = readNdjson((await chat("Back again?")).text); return events.at(-1).type === "done" && events; },
      { timeoutMs: 60_000, intervalMs: 3000, message: "chat served again once the providers return" });
    assert.ok(answered);
    await waitResolved(["VetScribeApprovalsOverdue", "VetScribeAuditChainVerificationFailed", "VetScribeTlsCertificateExpiringCritical",
      "VetScribeCredentialExpiringCritical", "VetScribeModelsUnavailable"], "the alerts resolving after recovery");
    await healthy.close?.();
  });
