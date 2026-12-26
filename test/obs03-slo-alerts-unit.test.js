// #188 OBS-03 unit: the Prometheus rule unit tests (promtool test rules: threshold boundaries, fast/medium/slow burns,
// low traffic, safe no-data behaviour and duplicate clinic-wide gauges), the generated SLO rule file, the ops probe's
// config/inventory parsing and exposition in isolation, and the OBS-01 signals OBS-03 adds (the 0.3 s latency bucket,
// streamed agent turn outcomes and model availability). Synthetic values only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { ROOT, prometheusNetworkPlan, prometheusTools, writePrometheusFiles } from "./helpers/prometheus.js";
import { collectOperationalGauges, createMetrics, modelAvailability, renderExposition } from "../lib/metrics.js";
import { ProbeConfigError, certificateExpiryFromPem, createOpsProbe, parseCredentialInventory, parseProbeConfig } from "../lib/opsProbe.js";
import { SLO_RULES_FILE, generateSloRules } from "../scripts/generate-slo-rules.js";

const tools = prometheusTools();
const CERT = path.join(ROOT, "test/fixtures/obs03/synthetic-public-cert.pem");
const SECRET = "syn-secret-value-DO-NOT-EXPORT-4471";

test("OBS-03 unit AC1a/AC1b: Prometheus rule unit tests pass (boundaries, burns, low traffic, no data, duplicate gauges)", { skip: tools.skip ?? false, timeout: 180_000 }, () => {
  for (const file of ["deploy/prometheus/tests/vetscribe-slo.test.yml", "deploy/prometheus/tests/vetscribe-ops.test.yml"]) {
    const result = tools.promtool(["test", "rules", file]);
    assert.equal(result.status, 0, `${file}\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /SUCCESS/);
  }
});

test("OBS-03 unit AC1a: the committed SLO rule file is the generator's output", async () => {
  assert.equal(await readFile(path.join(ROOT, SLO_RULES_FILE), "utf8"), generateSloRules());
});

test("OBS-03 unit AC1a: the read latency threshold has its own histogram bucket", () => {
  const metrics = createMetrics();
  metrics.observeHttp({ method: "GET", route: "/api/patients", status: 200, durationMs: 290 });
  metrics.observeHttp({ method: "GET", route: "/api/patients", status: 200, durationMs: 310 });
  const text = renderExposition(metrics.families());
  assert.match(text, /^vet_http_request_duration_seconds_bucket\{method="GET",route="\/api\/patients",le="0\.25"\} 0$/m);
  assert.match(text, /^vet_http_request_duration_seconds_bucket\{method="GET",route="\/api\/patients",le="0\.3"\} 1$/m);
  assert.match(text, /^vet_http_request_duration_seconds_bucket\{method="GET",route="\/api\/patients",le="0\.5"\} 2$/m);
});

test("OBS-03 unit F1: streamed agent turn outcomes use closed vocabularies", () => {
  const metrics = createMetrics();
  // Known series start at 0 (a restart's first failures are an increase Prometheus can see).
  assert.match(renderExposition(metrics.families()), /^vet_agent_turns_total\{source="intake",outcome="provider_unavailable"\} 0$/m);
  metrics.observeAgentTurn({ source: "chat", outcome: "success" });
  metrics.observeAgentTurn({ source: "chat", outcome: "provider_unavailable" });
  metrics.observeAgentTurn({ source: "intake", outcome: "agent_error" });
  metrics.observeAgentTurn({ source: "intake", outcome: "tool_limit" });
  metrics.observeAgentTurn({ source: "SYN-PATIENT-7781", outcome: "ECONNREFUSED 10.0.0.1 /api/patients/SYN-PATIENT-7781" });
  const text = renderExposition(metrics.families());
  assert.match(text, /^# TYPE vet_agent_turns_total counter$/m);
  assert.match(text, /^vet_agent_turns_total\{source="chat",outcome="success"\} 1$/m);
  assert.match(text, /^vet_agent_turns_total\{source="chat",outcome="provider_unavailable"\} 1$/m);
  assert.match(text, /^vet_agent_turns_total\{source="intake",outcome="agent_error"\} 1$/m);
  assert.match(text, /^vet_agent_turns_total\{source="intake",outcome="tool_limit"\} 1$/m);
  assert.match(text, /^vet_agent_turns_total\{source="other",outcome="other"\} 1$/m);
  assert.doesNotMatch(text, /SYN-PATIENT|ECONNREFUSED|10\.0\.0\.1/);
});

test("OBS-03 unit F1/C8: model availability is a scrape-time gauge; no pool means no sample, a failing pool is source down", async () => {
  const authority = { read: async (work) => work({ stateStats: async () => ({ total: 0, oldest: null, groups: {} }), listSnapshots: async () => [] }) };
  const families = async (models) => Object.fromEntries((await collectOperationalGauges({ authority, models })).map((f) => [f.name, f]));
  const down = await families(async () => ({ available: false }));
  assert.deepEqual(down.vet_model_available.samples, [{ labels: {}, value: 0 }]);
  assert.ok(down.vet_metrics_source_up.samples.some((s) => s.labels.source === "models" && s.value === 1));
  const up = await families(async () => ({ available: true }));
  assert.deepEqual(up.vet_model_available.samples, [{ labels: {}, value: 1 }]);
  const failing = await families(async () => { throw new Error(`pool failed ${SECRET}`); });
  assert.deepEqual(failing.vet_model_available.samples, []);
  assert.ok(failing.vet_metrics_source_up.samples.some((s) => s.labels.source === "models" && s.value === 0));
  const none = await families(null);
  assert.deepEqual(none.vet_model_available.samples, []);
  assert.ok(!none.vet_metrics_source_up.samples.some((s) => s.labels.source === "models"));
  assert.doesNotMatch(renderExposition(Object.values(failing)), new RegExp(SECRET));
});

test("OBS-03 unit F1/C8: a model counts as available only while an evaluated provider's breaker is closed", () => {
  const closed = { provider: "openai", state: "closed", since: "2026-12-26T00:00:00Z", reason: null };
  assert.deepEqual(modelAvailability({ available: true, providers: [closed] }), { available: true });
  // Backoff passed (the pool may try again) but nothing has worked yet: not available.
  assert.deepEqual(modelAvailability({ available: true, providers: [{ ...closed, state: "open", reason: "connection" }] }), { available: false });
  assert.deepEqual(modelAvailability({ available: true, providers: [{ ...closed, state: "half-open", reason: "connection" }] }), { available: false });
  assert.deepEqual(modelAvailability({ available: true, providers: [{ ...closed, reason: "not_evaluated" }] }), { available: false });
  assert.deepEqual(modelAvailability({ available: false, providers: [closed] }), { available: false });
  assert.deepEqual(modelAvailability(null), { available: false });
});

test("OBS-03 unit AC1b: probe config is strict, names are bounded, and values are never echoed", () => {
  const config = parseProbeConfig({
    configFormat: 1,
    http: [{ target: "readyz", url: "https://clinic.example/readyz" }],
    checks: [{ check: "audit_chain", argv: ["node", "scripts/archive.js", "verify", "--config", "/etc/vetscribe/archive.json"] }],
    certificates: [{ certificate: "public", file: "/etc/ssl/clinic.pem" }, { certificate: "proxy", host: "clinic.example" }],
    credentialInventory: "/etc/vetscribe/credentials.json",
  });
  assert.equal(config.http[0].intervalSeconds, 30, "the ADR's 30 s synthetic probe is the default");
  assert.equal(config.checks[0].intervalSeconds, 3600);
  assert.equal(config.certificates[1].port, 443);
  for (const bad of [
    { configFormat: 1, http: [{ target: "SYN-PATIENT-7781", url: "https://clinic.example/readyz" }] },
    { configFormat: 1, http: [{ target: "/api/patients/:id", url: "https://clinic.example/readyz" }] },
    { configFormat: 1, http: [{ target: "readyz", url: "file:///etc/passwd" }] },
    { configFormat: 1, checks: [{ check: "audit_chain", argv: [] }] },
    { configFormat: 1, checks: [{ check: "a", argv: ["x"] }, { check: "a", argv: ["y"] }] },
    { configFormat: 1, certificates: [{ certificate: "public", file: "/a", host: "b" }] },
    { configFormat: 1, token: SECRET },
    { configFormat: 2 },
  ]) {
    assert.throws(() => parseProbeConfig(bad), (error) => error instanceof ProbeConfigError && !error.message.includes(SECRET) && !error.message.includes("SYN-PATIENT"), JSON.stringify(bad));
  }
});

test("OBS-03 unit AC1b: the credential inventory carries names and expiry times only; secret-shaped keys are refused", () => {
  assert.deepEqual(parseCredentialInventory({ inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "2027-03-01T00:00:00Z" }] }),
    [{ credential: "oidc-client-secret", expiresAtMs: Date.parse("2027-03-01T00:00:00Z") }]);
  for (const bad of [
    { inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "2027-03-01T00:00:00Z", secret: SECRET }] },
    { inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "2027-03-01T00:00:00Z", value: SECRET }] },
    { inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "next spring" }] },
    { inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "2027-03-01" }] },
    { inventoryFormat: 1, credentials: [{ credential: SECRET, expiresAt: "2027-03-01T00:00:00Z" }] },
    { inventoryFormat: 1, credentials: [{ credential: "a", expiresAt: "2027-03-01T00:00:00Z" }, { credential: "a", expiresAt: "2028-03-01T00:00:00Z" }] },
  ]) {
    assert.throws(() => parseCredentialInventory(bad), (error) => error instanceof ProbeConfigError && !error.message.includes(SECRET), JSON.stringify(bad));
  }
});

test("OBS-03 unit AC1b: certificate expiry is read from a public PEM", async () => {
  assert.equal(certificateExpiryFromPem(await readFile(CERT, "utf8")), Date.parse("2036-01-01T00:00:00Z"));
  assert.throws(() => certificateExpiryFromPem("not a certificate"), ProbeConfigError);
});

test("OBS-03 unit AC1b: the probe exposition reports checks, readiness, certificates and credentials with bounded labels only", async () => {
  let clock = Date.parse("2027-01-10T00:00:00Z");
  const commands = [];
  const files = {
    "/etc/vetscribe/credentials.json": JSON.stringify({ inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "2027-01-20T00:00:00Z" }] }),
    "/etc/ssl/clinic.pem": await readFile(CERT, "utf8"),
  };
  const probe = createOpsProbe({
    config: parseProbeConfig({
      configFormat: 1,
      http: [{ target: "readyz", url: "https://clinic.example/readyz?clinic=SYN-PATIENT-7781" }, { target: "down", url: "https://down.example/readyz" }],
      checks: [{ check: "audit_chain", argv: ["node", "scripts/archive.js", "verify", "--config", `/etc/${SECRET}.json`] }, { check: "datastore", argv: ["false"] }],
      certificates: [{ certificate: "public", file: "/etc/ssl/clinic.pem" }, { certificate: "missing", file: "/etc/ssl/missing.pem" }, { certificate: "proxy", host: "clinic.example" }],
      credentialInventory: "/etc/vetscribe/credentials.json",
    }),
    now: () => clock,
    runCommand: async ({ argv }) => { commands.push(argv); return { code: argv[0] === "node" ? 0 : 1 }; },
    fetchStatus: async (url) => { if (url.includes("down")) throw new Error(`connect ECONNREFUSED ${SECRET}`); return 200; },
    readText: async (file) => { if (!(file in files)) throw new Error(`ENOENT ${file}`); return files[file]; },
    tlsExpiry: async () => Date.parse("2027-01-12T00:00:00Z"),
  });
  await probe.runDue();
  const text = probe.exposition();
  const sample = (line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
  assert.equal(sample('vet_probe_http_success{target="readyz"}'), 1);
  assert.equal(sample('vet_probe_http_success{target="down"}'), 0);
  assert.equal(sample('vet_probe_check_success{check="audit_chain"}'), 1);
  assert.equal(sample('vet_probe_check_success{check="datastore"}'), 0);
  assert.equal(sample('vet_probe_check_last_run_timestamp_seconds{check="audit_chain"}'), clock / 1000);
  assert.equal(sample('vet_probe_check_interval_seconds{check="audit_chain"}'), 3600);
  assert.equal(sample('vet_tls_certificate_expiry_timestamp_seconds{certificate="public"}'), Date.parse("2036-01-01T00:00:00Z") / 1000);
  assert.equal(sample('vet_tls_certificate_expiry_timestamp_seconds{certificate="proxy"}'), Date.parse("2027-01-12T00:00:00Z") / 1000);
  assert.equal(sample('vet_tls_certificate_probe_success{certificate="missing"}'), 0);
  assert.equal(sample('vet_tls_certificate_expiry_timestamp_seconds{certificate="missing"}'), undefined, "an unreadable certificate has no expiry sample");
  assert.equal(sample('vet_credential_expiry_timestamp_seconds{credential="oidc-client-secret"}'), Date.parse("2027-01-20T00:00:00Z") / 1000);
  assert.equal(sample("vet_probe_inventory_success"), 1);
  assert.doesNotMatch(text, new RegExp(`${SECRET}|SYN-PATIENT|clinic\\.example|ECONNREFUSED|ENOENT|scripts/archive`));

  // Not due yet: commands are not rerun. After the interval they are; an invalid inventory reports 0 and no credentials.
  await probe.runDue();
  assert.equal(commands.length, 2);
  files["/etc/vetscribe/credentials.json"] = JSON.stringify({ inventoryFormat: 1, credentials: [{ credential: "oidc-client-secret", expiresAt: "2027-01-20T00:00:00Z", value: SECRET }] });
  clock += 3600_000;
  await probe.runDue();
  assert.equal(commands.length, 4);
  const later = probe.exposition();
  assert.match(later, /^vet_probe_inventory_success 0$/m);
  assert.doesNotMatch(later, /^vet_credential_expiry_timestamp_seconds\{/m);
  assert.doesNotMatch(later, new RegExp(SECRET));
});

test("OBS-03 unit: the Prometheus test container reaches loopback listeners on Linux and Docker Desktop alike", () => {
  // Linux: host networking, Prometheus on an allocated loopback port, scrapes 127.0.0.1, nothing published with -p.
  const linux = prometheusNetworkPlan({ platform: "linux", env: {}, listenPort: 41234 });
  assert.deepEqual(linux, { mode: "host", scrapeHost: "127.0.0.1", publish: false, dockerArgs: ["--network", "host"],
    listenAddress: "127.0.0.1:41234", listenPort: 41234 });
  assert.ok(!linux.dockerArgs.includes("-p") && !linux.dockerArgs.includes("--add-host"));
  // macOS (Docker Desktop): bridge, host.docker.internal, port 9090 published on 127.0.0.1 only.
  for (const platform of ["darwin", "win32"]) {
    const desktop = prometheusNetworkPlan({ platform, env: {} });
    assert.equal(desktop.mode, "bridge");
    assert.equal(desktop.scrapeHost, "host.docker.internal");
    assert.deepEqual(desktop.dockerArgs, ["--add-host", "host.docker.internal:host-gateway", "-p", "127.0.0.1::9090"]);
    assert.equal(desktop.listenAddress, ":9090");
  }
  // Overrides: mode and scrape host; an unknown mode is refused rather than guessed.
  assert.equal(prometheusNetworkPlan({ platform: "linux", env: { VET_PROMETHEUS_NETWORK: "bridge" } }).mode, "bridge");
  assert.equal(prometheusNetworkPlan({ platform: "darwin", env: { VET_PROMETHEUS_NETWORK: "host" }, listenPort: 5 }).listenAddress, "127.0.0.1:5");
  assert.equal(prometheusNetworkPlan({ platform: "linux", env: { VET_PROMETHEUS_HOST: "::1" } }).scrapeHost, "::1");
  assert.throws(() => prometheusNetworkPlan({ platform: "linux", env: { VET_PROMETHEUS_NETWORK: "none" } }), /host or bridge/);
});

test("OBS-03 unit: the Prometheus test fixture is readable by the image's non-root user under native Linux modes", async (t) => {
  // prom/prometheus runs as nobody; native Docker enforces host modes, so mkdtemp's 0700 would refuse the mount.
  const previous = process.umask(0o077);
  let dir;
  try { dir = await writePrometheusFiles({ "prometheus.yml": "global: {}\n", "rules.yml": "groups: []\n" }); } finally { process.umask(previous); }
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal((await stat(dir)).mode & 0o777, 0o755);
  for (const name of ["prometheus.yml", "rules.yml"]) assert.equal((await stat(path.join(dir, name))).mode & 0o777, 0o644);
});
