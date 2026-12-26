// #188 OBS-03: the project-supported Prometheus rule runner for tests. `promtool` on PATH is used directly; otherwise the
// pinned Prometheus image runs promtool and a disposable Prometheus server through Docker. Neither available: the
// caller skips with the reason returned here. Nothing here touches live infrastructure: the server only scrapes
// 127.0.0.1 listeners of this test run (through host.docker.internal) and is removed afterwards.
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PROMETHEUS_IMAGE = process.env.VET_PROMETHEUS_IMAGE || "prom/prometheus:v3.5.0";
// Docker Desktop resolves host.docker.internal itself; elsewhere host-gateway maps it (the host listener must then
// accept the bridge address, so Linux runners should set VET_PROMETHEUS_HOST to an address Prometheus can reach).
export const SCRAPE_HOST = process.env.VET_PROMETHEUS_HOST || "host.docker.internal";

const run = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", timeout: 120_000, ...options });
let cached;

// { promtool(args, { cwd }) => { status, stdout, stderr }, docker: boolean } or { skip: "<reason>" }.
export function prometheusTools() {
  if (cached) return cached;
  const local = run("promtool", ["--version"]);
  const dockerUp = run("docker", ["info", "--format", "{{.ServerVersion}}"]).status === 0;
  let image = false;
  if (dockerUp) {
    image = run("docker", ["image", "inspect", PROMETHEUS_IMAGE]).status === 0 || run("docker", ["pull", PROMETHEUS_IMAGE], { timeout: 300_000 }).status === 0;
  }
  if (local.status !== 0 && !image) {
    cached = { skip: `promtool is not on PATH and Docker cannot run ${PROMETHEUS_IMAGE}` };
    return cached;
  }
  // args name files relative to cwd (the repository by default); in Docker, cwd is mounted read-only at /w.
  const promtool = (args, { cwd = ROOT } = {}) => {
    if (local.status === 0) return run("promtool", args, { cwd });
    return run("docker", ["run", "--rm", "-v", `${cwd}:/w:ro`, "-w", "/w", "--entrypoint", "/bin/promtool", PROMETHEUS_IMAGE, ...args]);
  };
  cached = { promtool, docker: image, serverSkip: image ? null : `Docker cannot run ${PROMETHEUS_IMAGE} (a Prometheus server is needed)` };
  return cached;
}

// Starts a disposable Prometheus server with the given files in /etc/prometheus (prometheus.yml plus rule files).
export async function startPrometheus(t, files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-188-prom-"));
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
  const started = run("docker", ["run", "-d", "--rm", "--add-host", "host.docker.internal:host-gateway", "-p", "127.0.0.1::9090",
    "-v", `${dir}:/etc/prometheus:ro`, PROMETHEUS_IMAGE, "--config.file=/etc/prometheus/prometheus.yml", "--storage.tsdb.path=/prometheus",
    "--web.listen-address=:9090"]);
  if (started.status !== 0) throw new Error(`prometheus did not start: ${started.stderr}`);
  const id = started.stdout.trim();
  t.after(async () => { run("docker", ["rm", "-f", id]); await rm(dir, { recursive: true, force: true }); });
  const port = /:(\d+)\s*$/m.exec(run("docker", ["port", id, "9090/tcp"]).stdout)?.[1];
  if (!port) throw new Error("prometheus port not published");
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const ready = await fetch(`${base}/-/ready`).then((r) => r.ok, () => false);
    if (ready) break;
    if (i > 300) throw new Error(`prometheus not ready: ${run("docker", ["logs", id]).stderr.slice(-2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const api = async (route) => {
    const body = await (await fetch(`${base}${route}`)).json();
    if (body.status !== "success") throw new Error(`prometheus ${route}: ${JSON.stringify(body)}`);
    return body.data;
  };
  return {
    base,
    logs: () => run("docker", ["logs", id]).stderr,
    query: async (expr) => (await api(`/api/v1/query?query=${encodeURIComponent(expr)}`)).result,
    rules: async () => (await api("/api/v1/rules")).groups,
    alerts: async () => (await api("/api/v1/alerts")).alerts,
    targets: async () => (await api("/api/v1/targets")).activeTargets,
  };
}

// Polls until check() returns a truthy value; the message names what never happened.
export async function eventually(check, { timeoutMs = 60_000, intervalMs = 500, message = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${message}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// Scrape config for the app (job vetscribe, the metrics-read bearer) and the ops probe (job vetscribe-probe).
export function prometheusConfig({ app = [], probe = [], token, interval = "1s", ruleFiles = [] }) {
  const targets = (list) => `[${list.map((target) => JSON.stringify(target)).join(", ")}]`;
  return `global:
  scrape_interval: ${interval}
  evaluation_interval: ${interval}
rule_files:
${ruleFiles.map((file) => `  - /etc/prometheus/${file}`).join("\n")}
scrape_configs:
  - job_name: vetscribe
    metrics_path: /api/metrics
    authorization: { type: Bearer, credentials: ${JSON.stringify(token)} }
    static_configs: [{ targets: ${targets(app)} }]
  - job_name: vetscribe-probe
    metrics_path: /metrics
    static_configs: [{ targets: ${targets(probe)} }]
`;
}

