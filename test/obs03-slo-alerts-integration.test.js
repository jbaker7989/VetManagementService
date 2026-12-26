// #188 OBS-03 integration: the actual rule files are checked by promtool and loaded with their recording dependencies
// into a real Prometheus 3.5 server. It scrapes two app replicas (real HTTP, one shared SQLite clinic authority, the
// real provider pool with a fake provider) and the ops probe, which runs the existing `npm run restore -- verify`
// command on the synthetic clinic volume. Every rule evaluates without error, representative production families
// produce the recorded series, a clinic-wide gauge reported by both replicas is not doubled, and every alert links
// to a runbook section that lists exactly three first checks. Synthetic data only; no live infrastructure.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createProviderPool } from "../lib/agents/providerPool.js";
import { createMetrics } from "../lib/metrics.js";
import { createOpsProbe, parseProbeConfig, startProbeServer } from "../lib/opsProbe.js";
import { RUNBOOK_BASE_URL } from "../scripts/generate-slo-rules.js";
import { createTempStore } from "./helpers/app.js";
import { ORIGIN, TOKENS, call, clinicEnv, machine, sha256 } from "./helpers/audit-history.js";
import { ROOT, SCRAPE_HOST, eventually, prometheusConfig, prometheusTools, startPrometheus } from "./helpers/prometheus.js";

const tools = prometheusTools();
const RULE_FILES = ["vetscribe-slo.rules.yml", "vetscribe-ops.rules.yml"];
const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const CATALOG = { catalogVersion: "syn-catalog-1", sources: { ecfr: { asOf: "2026-12-01" } } };
const RUNBOOK = path.join(ROOT, "docs/devops/on-call-runbook.md");

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// GitHub's heading anchors: lower case, punctuation removed, spaces to hyphens.
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{Letter}\p{Number} _-]/gu, "").replace(/ /g, "-");
export function runbookSections(markdown) {
  const sections = new Map();
  let current = null;
  for (const line of markdown.split("\n")) {
    const heading = /^#{2,4} (.+)$/.exec(line);
    if (heading) { current = { heading: heading[1], lines: [] }; sections.set(slug(heading[1]), current); continue; }
    current?.lines.push(line);
  }
  return sections;
}
// The numbered items directly under "First three checks".
export function firstChecks(section) {
  const start = section.lines.findIndex((line) => /^\*\*First three checks/.test(line));
  if (start < 0) return [];
  const items = [];
  for (const line of section.lines.slice(start + 1)) {
    if (/^\d+\. /.test(line)) items.push(line);
    else if (line.trim() === "" && !items.length) continue;
    else if (!/^ {3,}\S/.test(line)) break;
  }
  return items;
}

test("OBS-03 integration AC1/AC2: actual rules load and evaluate on production families, gauges are not doubled, links reach three-check runbook sections",
  { skip: tools.skip ?? tools.serverSkip ?? false, timeout: 240_000 }, async (t) => {
    for (const file of RULE_FILES) {
      const checked = tools.promtool(["check", "rules", `deploy/prometheus/rules/${file}`]);
      assert.equal(checked.status, 0, `${file}\n${checked.stdout}\n${checked.stderr}`);
    }

    // Two replicas over one clinic authority, with one pending proposal and one failed draft job.
    const temp = await createTempStore({ patients: [{ id: "SYN-PATIENT-7781", name: "Rex Syntheticus", species: "dog", owner: { name: "owner-syn-5512", phone: "555-0199" } }] });
    const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
    const state = createDurableState({ authority: temp.store.authority });
    const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
    const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service, timeoutMs: 600_000 });
    approvals.propose("syn-session-4410", "upsert_patient", { id: "SYN-PATIENT-7781", weightKg: 30 }, "chat", service).catch(() => {});
    await state.put("agent_jobs", { id: "job-syn-1", owner: "open", ttlMs: 3_600_000,
      data: { agentId: "visit-summary", event: "visit.closed", visitId: "SYN-VISIT-3301", status: "failed", attempts: 3, queuedAt: Date.now(), nextAt: Date.now() } });
    await temp.store.snapshot("scheduled");
    const dir = await mkdtemp(path.join(os.tmpdir(), "vet-188-int-"));
    t.after(() => rm(dir, { recursive: true, force: true }));

    const replicas = [];
    for (let i = 0; i < 2; i++) {
      const port = await freePort();
      const pool = createProviderPool({ env: { VET_AGENT_MODELS: "openrouter/syn-model-a,openai/syn-model-b" }, mode: "development",
        eligibility: { clinical: async () => true, rx: async () => true } });
      const env = { ...clinicEnv(), PORT: String(port), ALLOWED_ORIGINS: `${ORIGIN},http://${SCRAPE_HOST}:${port}`, VET_METRICS_ENABLED: "true",
        VET_API_CLIENTS: JSON.stringify([{ id: "reader", sha256: sha256(TOKENS.read), permissions: ["read"] }, { id: "scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"] }]) };
      const server = createApp({ dataStore: temp.store, state, approvals, workflow, providerPool: pool, metrics: createMetrics(), catalogManifest: CATALOG, env }).listen(port, "127.0.0.1");
      await once(server, "listening");
      replicas.push({ port, base: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); } });
    }

    // The ops probe: readiness of replica 0, the existing datastore/audit verify command, a certificate and an inventory.
    const inventory = path.join(dir, "credentials.json");
    await writeFile(inventory, JSON.stringify({ inventoryFormat: 1, credentials: [{ credential: "metrics-scrape", expiresAt: "2027-06-01T00:00:00Z" }] }));
    const probe = createOpsProbe({ config: parseProbeConfig({
      configFormat: 1,
      http: [{ target: "readyz", url: `${replicas[0].base}/readyz`, intervalSeconds: 5 }],
      checks: [{ check: "audit_chain", argv: [process.execPath, path.join(ROOT, "scripts/restore.js"), "verify", "--data-dir", path.dirname(temp.patientsPath)], intervalSeconds: 60 }],
      certificates: [{ certificate: "public", file: path.join(ROOT, "test/fixtures/obs03/synthetic-public-cert.pem") }],
      credentialInventory: inventory,
    }) });
    const probePort = await freePort();
    const probeServer = await startProbeServer({ probe, host: "127.0.0.1", port: probePort });
    t.after(async () => { await probeServer.close(); for (const replica of replicas) await replica.close(); await approvals.cancelAll(); await temp.close(); });

    // Representative traffic: reads, a refused request (4xx, outside the SLI) and an unknown route.
    for (const replica of replicas) {
      for (let i = 0; i < 5; i++) assert.equal((await call(replica.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 200);
      assert.equal((await call(replica.base, "/api/patients/SYN-PATIENT-7781/contact", { headers: machine(TOKENS.read) })).status, 403);
    }

    const files = Object.fromEntries(await Promise.all(RULE_FILES.map(async (file) => [file, await readFile(path.join(ROOT, "deploy/prometheus/rules", file), "utf8")])));
    const prometheus = await startPrometheus(t, { ...files, "prometheus.yml": prometheusConfig({ token: METRICS_TOKEN, ruleFiles: RULE_FILES,
      app: replicas.map((replica) => `${SCRAPE_HOST}:${replica.port}`), probe: [`${SCRAPE_HOST}:${probePort}`] }) });

    await eventually(async () => (await prometheus.targets()).filter((target) => target.health === "up").length === 3,
      { message: "both replicas and the probe scraped", timeoutMs: 60_000 }).catch(async (error) => { throw new Error(`${error.message}\n${JSON.stringify(await prometheus.targets())}`); });
    // Traffic after the first scrape so rates have two samples.
    for (const replica of replicas) for (let i = 0; i < 5; i++) await call(replica.base, "/api/patients", { headers: machine(TOKENS.read) });

    const value = async (expr) => (await prometheus.query(expr)).map((r) => Number(r.value[1]));
    await eventually(async () => (await value("vetscribe:sli_requests:rate5m"))[0] > 0, { message: "the availability SLI from real request counters" });
    assert.deepEqual(await value("vetscribe:availability_error_ratio:rate5m"), [0], "no 5xx: a zero error ratio; the 403 is outside the SLI");
    await eventually(async () => (await value('vetscribe:latency_slow_ratio:rate5m{sli="read_latency"}')).length === 1, { message: "the read latency SLI from real histograms" });

    // The clinic-wide gauges are reported by both replicas; the recorded value is one clinic's figure, not the sum.
    await eventually(async () => (await value('sum(vet_approval_queue_depth{job="vetscribe"})'))[0] === 2, { message: "both replicas report the queue" });
    assert.deepEqual(await value("vetscribe:approval_queue_depth:max"), [1]);
    assert.deepEqual(await value("vetscribe:agent_jobs_failed:max"), [1]);
    assert.equal((await value("vetscribe:snapshot_age_seconds:max")).length, 1);
    assert.equal((await value("vetscribe:rx_catalog_age_days:max")).length, 1);
    assert.equal((await value("vetscribe:approval_queue_oldest_age_seconds:max")).length, 1);
    assert.deepEqual(await value("vetscribe:model_available:max"), [1]);

    // Probe families: the real verify command passed; certificate and credential expiry are absolute timestamps.
    await eventually(async () => (await value('vet_probe_check_success{check="audit_chain"}'))[0] === 1, { message: "the existing verify command run by the probe" });
    assert.deepEqual(await value('vet_probe_http_success{target="readyz"}'), [1]);
    assert.ok((await value('vetscribe:tls_certificate_expiry_seconds:min{certificate="public"}'))[0] > 300 * 86400);
    assert.ok((await value('vetscribe:credential_expiry_seconds:min{credential="metrics-scrape"}'))[0] > 0);

    // Every rule evaluated without error, and every alert links to a three-check runbook section.
    const sections = runbookSections(await readFile(RUNBOOK, "utf8"));
    await eventually(async () => (await prometheus.rules()).flatMap((group) => group.rules).every((rule) => rule.health === "ok"),
      { message: "every rule evaluated", timeoutMs: 30_000 }).catch(async (error) => {
      throw new Error(`${error.message}\n${JSON.stringify((await prometheus.rules()).flatMap((g) => g.rules).filter((r) => r.health !== "ok").map((r) => [r.name, r.lastError]))}`);
    });
    const rules = (await prometheus.rules()).flatMap((group) => group.rules);
    const alerts = rules.filter((rule) => rule.type === "alerting");
    assert.ok(alerts.length >= 30, `alerting rules loaded: ${alerts.length}`);
    const covered = new Set();
    for (const alert of alerts) {
      assert.ok(["page", "ticket"].includes(alert.labels.severity), `${alert.name} severity`);
      assert.ok(alert.annotations.summary, `${alert.name} summary`);
      const url = alert.annotations.runbook_url ?? "";
      assert.ok(url.startsWith(`${RUNBOOK_BASE_URL}#`), `${alert.name} runbook_url ${url}`);
      const anchor = url.slice(RUNBOOK_BASE_URL.length + 1);
      const section = sections.get(anchor);
      assert.ok(section, `${alert.name}: runbook section #${anchor} exists`);
      assert.equal(firstChecks(section).length, 3, `${alert.name}: #${anchor} lists exactly three first checks`);
      assert.ok(section.lines.join("\n").includes(alert.name), `${alert.name}: its section names the alert`);
      covered.add(alert.name);
    }
    for (const required of ["VetScribeAvailabilityBurnFast", "VetScribeReadLatencyBurnFast", "VetScribeMutationLatencyBurnFast", "VetScribeModelsUnavailable",
      "VetScribeApprovalsOverdue", "VetScribeDraftJobsFailed", "VetScribeArchiveBacklog", "VetScribeCatalogAging", "VetScribeSnapshotStale",
      "VetScribeAuditChainVerificationFailed", "VetScribeTlsCertificateExpiring", "VetScribeCredentialExpiring", "VetScribeMetricsAbsent"]) {
      assert.ok(covered.has(required), `${required} is loaded`);
    }
    const recording = rules.filter((rule) => rule.type === "recording").map((rule) => rule.name);
    for (const name of ["vetscribe:availability_error_ratio:rate1h", "vetscribe:latency_slow_ratio:rate6h", "vetscribe:approval_queue_oldest_age_seconds:max"]) {
      assert.ok(recording.includes(name), `${name} recorded`);
    }
  });
