// #188 OBS-03: the external operations probe (job "vetscribe-probe"; scripts/ops-probe.js). It supplies the alert inputs
// the app cannot measure about itself, as Prometheus text exposition with bounded labels:
// - the ADR's 30-second synthetic readiness probe (vet_probe_http_success{target}),
// - results of existing operator verification commands, such as `node scripts/archive.js verify` (audit hash chain
//   and archive integrity) or `npm run restore -- verify` (datastore and audit health): vet_probe_check_*{check},
// - TLS certificate expiry from a PEM file or a live handshake (vet_tls_certificate_*{certificate}),
// - credential expiry times from an operator inventory exported from the authoritative system (secrets manager, IdP
//   or VET_API_CLIENTS rotation records): vet_credential_expiry_timestamp_seconds{credential}.
// Labels are operator-chosen names from NAME. URLs, hosts, file paths, argv, command output, exception text and
// secrets never reach a label or a value; config and inventory errors use fixed messages that echo no input.
// See docs/devops/slo-alerts.md and docs/devops/on-call-runbook.md.
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import tls from "node:tls";
import { once } from "node:events";
import { z } from "zod";
import { renderExposition } from "./metrics.js";

export const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export class ProbeConfigError extends Error {}

const name = z.string().regex(NAME);
const seconds = (min, max, fallback) => z.number().int().min(min).max(max).default(fallback);
const httpUrl = z.string().url().refine((value) => /^https?:$/.test(new URL(value).protocol));
const unique = (key) => (list) => new Set(list.map((item) => item[key])).size === list.length;
const CONFIG = z.object({
  configFormat: z.literal(1),
  http: z.array(z.object({ target: name, url: httpUrl, intervalSeconds: seconds(5, 3600, 30), timeoutMs: seconds(100, 60_000, 5000) }).strict())
    .max(16).refine(unique("target")).default([]),
  checks: z.array(z.object({ check: name, argv: z.array(z.string().min(1).max(4096)).min(1).max(64), cwd: z.string().min(1).optional(),
    intervalSeconds: seconds(5, 86_400, 3600), timeoutMs: seconds(1000, 3_600_000, 600_000) }).strict())
    .max(16).refine(unique("check")).default([]),
  certificates: z.array(z.union([
    z.object({ certificate: name, file: z.string().min(1) }).strict(),
    z.object({ certificate: name, host: z.string().min(1).max(253), port: z.number().int().min(1).max(65_535).default(443),
      servername: z.string().min(1).max(253).optional(), timeoutMs: seconds(100, 60_000, 5000) }).strict(),
  ])).max(32).refine(unique("certificate")).default([]),
  credentialInventory: z.string().min(1).optional(),
  inventoryIntervalSeconds: seconds(5, 86_400, 300),
}).strict();
// Names and expiry times only: any other key (secret, value, token ...) is refused, so no secret can be exported.
const INVENTORY = z.object({
  inventoryFormat: z.literal(1),
  credentials: z.array(z.object({ credential: name, expiresAt: z.string().datetime({ offset: true }) }).strict()).max(256).refine(unique("credential")),
}).strict();

export function parseProbeConfig(value) {
  const parsed = CONFIG.safeParse(value);
  if (!parsed.success) throw new ProbeConfigError("Invalid ops probe config (see docs/devops/slo-alerts.md#ops-probe)");
  return parsed.data;
}

export function parseCredentialInventory(value) {
  const parsed = INVENTORY.safeParse(value);
  if (!parsed.success) throw new ProbeConfigError("Invalid credential inventory (see docs/devops/slo-alerts.md#credential-inventory)");
  return parsed.data.credentials.map(({ credential, expiresAt }) => ({ credential, expiresAtMs: Date.parse(expiresAt) }));
}

export function certificateExpiryFromPem(pem) {
  try {
    const certificate = new X509Certificate(pem);
    const at = certificate.validToDate?.getTime() ?? Date.parse(certificate.validTo);
    if (!Number.isFinite(at)) throw new Error();
    return at;
  } catch {
    throw new ProbeConfigError("Not a PEM certificate");
  }
}

// Default effects (tests inject their own).
function runCommandDefault({ argv, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(argv[0], argv.slice(1), { cwd, stdio: "ignore", env: process.env }); } catch { resolve({ code: null }); return; }
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.once("error", () => { clearTimeout(timer); resolve({ code: null }); });
    child.once("exit", (code) => { clearTimeout(timer); resolve({ code }); });
  });
}
async function fetchStatusDefault(url, timeoutMs) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  await response.body?.cancel();
  return response.status;
}
// Reads the presented certificate's expiry only; it does not judge trust (an internal CA is fine here).
function tlsExpiryDefault({ host, port, servername, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: servername ?? host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const at = Date.parse(socket.getPeerCertificate()?.valid_to ?? "");
      socket.end();
      if (Number.isFinite(at)) resolve(at); else reject(new Error("no certificate"));
    });
    socket.once("timeout", () => { socket.destroy(); reject(new Error("timeout")); });
    socket.once("error", reject);
  });
}

export function createOpsProbe({ config, now = Date.now, runCommand = runCommandDefault, fetchStatus = fetchStatusDefault,
  readText = (file) => readFile(file, "utf8"), tlsExpiry = tlsExpiryDefault } = {}) {
  const last = new Map(); // job key -> last start (ms)
  const running = new Set();
  const readiness = new Map(); // target -> { success, seconds }
  const checks = new Map(); // check -> { success, seconds, at, interval }
  let certificates = new Map(); // certificate -> { success, expiresAt }
  let credentials = null; // null: no inventory configured; { success, list }

  const due = (key, intervalSeconds) => !running.has(key) && (!last.has(key) || now() - last.get(key) >= intervalSeconds * 1000);
  const job = async (key, work) => {
    running.add(key);
    last.set(key, now());
    try { await work(); } finally { running.delete(key); }
  };

  const jobs = () => [
    ...config.http.map((target) => [`http:${target.target}`, target.intervalSeconds, async () => {
      const started = now();
      let success = 0;
      try { const status = await fetchStatus(target.url, target.timeoutMs); success = status >= 200 && status < 300 ? 1 : 0; } catch { success = 0; }
      readiness.set(target.target, { success, seconds: (now() - started) / 1000 });
    }]),
    ...config.checks.map((check) => [`check:${check.check}`, check.intervalSeconds, async () => {
      const started = now();
      let success = 0;
      try { success = (await runCommand({ argv: check.argv, cwd: check.cwd, timeoutMs: check.timeoutMs })).code === 0 ? 1 : 0; } catch { success = 0; }
      checks.set(check.check, { success, seconds: (now() - started) / 1000, at: now(), interval: check.intervalSeconds });
    }]),
    ...(config.certificates.length || config.credentialInventory ? [["inventory", config.inventoryIntervalSeconds, async () => {
      const next = new Map();
      await Promise.all(config.certificates.map(async (entry) => {
        try {
          const expiresAt = entry.file ? certificateExpiryFromPem(await readText(entry.file))
            : await tlsExpiry({ host: entry.host, port: entry.port, servername: entry.servername, timeoutMs: entry.timeoutMs });
          next.set(entry.certificate, { success: 1, expiresAt });
        } catch { next.set(entry.certificate, { success: 0, expiresAt: null }); }
      }));
      certificates = next;
      if (config.credentialInventory) {
        try { credentials = { success: 1, list: parseCredentialInventory(JSON.parse(await readText(config.credentialInventory))) }; }
        catch { credentials = { success: 0, list: [] }; }
      }
    }]] : []),
  ];

  async function runDue() {
    await Promise.all(jobs().filter(([key, interval]) => due(key, interval)).map(([key, , work]) => job(key, work)));
  }

  function exposition() {
    const gauge = (metric, help, samples) => ({ name: metric, help, type: "gauge", samples });
    const each = (map, label, pick) => [...map].map(([key, entry]) => ({ labels: { [label]: key }, value: pick(entry) }));
    return renderExposition([
      gauge("vet_probe_http_success", "Synthetic readiness probe answered 2xx (1) or not (0).", each(readiness, "target", (e) => e.success)),
      gauge("vet_probe_http_duration_seconds", "Synthetic readiness probe duration.", each(readiness, "target", (e) => e.seconds)),
      gauge("vet_probe_check_success", "The last run of a verification command exited 0 (1) or failed or timed out (0).", each(checks, "check", (e) => e.success)),
      gauge("vet_probe_check_duration_seconds", "Duration of the last verification command run.", each(checks, "check", (e) => e.seconds)),
      gauge("vet_probe_check_last_run_timestamp_seconds", "When the verification command last finished (Unix seconds).", each(checks, "check", (e) => e.at / 1000)),
      gauge("vet_probe_check_interval_seconds", "Configured interval between verification command runs.", each(checks, "check", (e) => e.interval)),
      gauge("vet_tls_certificate_expiry_timestamp_seconds", "When the TLS certificate expires (Unix seconds); missing when it could not be read.",
        each(certificates, "certificate", (e) => (e.expiresAt === null ? null : e.expiresAt / 1000))),
      gauge("vet_tls_certificate_probe_success", "The TLS certificate could be read (1) or not (0).", each(certificates, "certificate", (e) => e.success)),
      gauge("vet_credential_expiry_timestamp_seconds", "When the credential expires (Unix seconds), from the operator inventory.",
        (credentials?.list ?? []).map(({ credential, expiresAtMs }) => ({ labels: { credential }, value: expiresAtMs / 1000 }))),
      gauge("vet_probe_inventory_success", "The credential inventory was read and valid (1) or not (0); missing when none is configured.",
        credentials ? [{ labels: {}, value: credentials.success }] : []),
    ]);
  }

  return Object.freeze({ runDue, exposition });
}

// Serves GET /metrics and runs due work every tickMs. Anything else is 404.
export async function startProbeServer({ probe, host = "127.0.0.1", port = 9469, tickMs = 1000 }) {
  const tick = () => probe.runDue().catch(() => {});
  tick();
  const timer = setInterval(tick, tickMs);
  timer.unref?.();
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/metrics") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" }).end(probe.exposition());
  });
  server.listen(port, host);
  await once(server, "listening");
  return {
    address: server.address(),
    async close() { clearInterval(timer); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}
