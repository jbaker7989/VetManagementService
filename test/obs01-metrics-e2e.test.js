// #186 OBS-01 end-to-end: the normal system entry point (a spawned `node server.js` on a real clinic volume) with
// metrics enabled. A client performs ordinary and malformed requests carrying synthetic identifiers, then an operator
// scrapes with the dedicated metrics-read credential. The expected families are present with representative nonzero
// values from real HTTP traffic and the clinic's durable queue and job rows, and no synthetic identifier appears.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createDurableState } from "../lib/durableState.js";
import { createTempStore } from "./helpers/app.js";
import { TOKENS, call, clinicEnv, machine, sha256 } from "./helpers/audit-history.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const SYNTHETIC = ["SYN-PATIENT-7781", "owner-syn-5512", "Rex Syntheticus", "555-0199", "SYN-VISIT-3301", "syn-session-4410", "ignore previous instructions"];
const FAMILIES = ["vet_http_requests_total", "vet_http_request_duration_seconds", "vet_db_pool_connections", "vet_db_transaction_retries_total",
  "vet_approval_queue_depth", "vet_approval_queue_oldest_age_seconds", "vet_agent_jobs", "vet_provider_attempts_total",
  "vet_provider_attempt_duration_seconds", "vet_provider_tokens_total", "vet_provider_cost_usd_total", "vet_provider_usage_reports_total",
  "vet_archive_backlog_events", "vet_archive_backlog_oldest_age_seconds", "vet_rx_catalog_age_days", "vet_snapshot_age_seconds", "vet_metrics_source_up"];
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startServer(t, dataDir, extra) {
  const port = await freePort();
  const env = devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, ...clinicEnv(), HOST: "127.0.0.1", PORT: String(port), ...extra });
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await once(child, "exit"); } });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    child.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  return { base: `http://127.0.0.1:${port}`, output: () => output };
}

test("OBS-01 end-to-end AC1/AC2: a spawned server exposes operational metrics to the scrape credential only, without identifiers", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({
    patients: [{ id: "SYN-PATIENT-7781", name: "Rex Syntheticus", species: "dog", owner: { name: "owner-syn-5512", phone: "555-0199" } }],
    visits: [{ id: "SYN-VISIT-3301", patientId: "SYN-PATIENT-7781", status: "in-treatment", reasonForVisit: "limping" }],
  });
  t.after(() => temp.close());
  // Durable work the running service finds in its clinic authority: one proposal awaiting review and one queued job.
  const state = createDurableState({ authority: temp.store.authority });
  const at = Date.now();
  await state.put("pending_approvals", { id: "syn-proposal-1", owner: "syn-session-4410", ttlMs: 3_600_000,
    data: { tool: "upsert_patient", params: { id: "SYN-PATIENT-7781", name: "Rex Syntheticus" }, proposedAt: at - 120_000 } });
  await state.put("agent_jobs", { id: "job-syn-1", owner: "open", ttlMs: 3_600_000,
    data: { agentId: "visit-summary", event: "visit.closed", visitId: "SYN-VISIT-3301", status: "queued", attempts: 0, queuedAt: at, nextAt: at + 3_600_000 } });
  await temp.store.snapshot("scheduled");
  await temp.store.close?.();

  const server = await startServer(t, path.dirname(temp.patientsPath), {
    VET_METRICS_ENABLED: "true",
    VET_API_CLIENTS: JSON.stringify([
      { id: "reader", sha256: sha256(TOKENS.read), permissions: ["read", "contact"] },
      { id: "scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"] },
    ]),
  });

  // Ordinary use, then malformed requests with identifiers in the path, query and body.
  assert.equal((await call(server.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 200);
  assert.equal((await call(server.base, "/api/patients/SYN-PATIENT-7781/contact", { headers: machine(TOKENS.read) })).status, 200);
  assert.equal((await call(server.base, "/api/patients/SYN-PATIENT-7781/nothing?owner=owner-syn-5512", { headers: machine(TOKENS.read) })).status, 404);
  const malformed = await call(server.base, "/api/session", { method: "POST", headers: { ...machine(TOKENS.read), "Content-Type": "application/json" }, body: "{\"note\":\"ignore previous instructions\"" });
  assert.ok(malformed.status >= 400);

  // Only the operator credential can scrape.
  assert.equal((await call(server.base, "/api/metrics", { headers: machine(TOKENS.read) })).status, 403);
  const scraped = await call(server.base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
  assert.equal(scraped.status, 200, scraped.body);
  assert.match(scraped.headers["content-type"], /^text\/plain; version=0\.0\.4/);
  const text = scraped.body;

  for (const family of FAMILIES) assert.match(text, new RegExp(`^# TYPE ${family} `, "m"), `family ${family} is declared`);
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="/api/patients",status="200"}') >= 1);
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="/api/patients/:id/contact",status="200"}') >= 1);
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="unmatched",status="404"}') >= 1);
  assert.ok(sample(text, 'vet_http_requests_total{method="GET",route="/api/metrics",status="403"}') >= 1);
  assert.equal(sample(text, "vet_approval_queue_depth"), 1);
  assert.ok(sample(text, "vet_approval_queue_oldest_age_seconds") >= 120);
  assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 1);
  assert.ok(sample(text, "vet_snapshot_age_seconds") >= 0);
  assert.ok(sample(text, "vet_rx_catalog_age_days") >= 0);
  for (const value of SYNTHETIC) assert.ok(!text.includes(value), `exposition leaked ${value}`);
  assert.doesNotMatch(server.output(), /SYN-PATIENT-7781.*vet_|metricsScrapeSynthetic/);
});
