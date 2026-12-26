// #188 OBS-03: the project-supported Prometheus rule runner for tests. `promtool` on PATH is used directly; otherwise the
// pinned Prometheus image runs promtool and a disposable Prometheus server through Docker. Neither available: the
// caller skips with the reason returned here. Nothing here touches live infrastructure: the server only scrapes
// 127.0.0.1 listeners of this test run and is removed afterwards. Every listener, Prometheus's included, stays on
// loopback (see prometheusNetworkPlan).
import { spawnSync } from "node:child_process";
import net from "node:net";
import { once } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PROMETHEUS_IMAGE = process.env.VET_PROMETHEUS_IMAGE || "prom/prometheus:v3.5.0";

// How the Prometheus container reaches the 127.0.0.1 listeners of this test run, and how the test reaches it.
// - "host" (default on Linux): `--network host`, so the container shares the host's loopback. Prometheus listens on
//   127.0.0.1:<listenPort> (a port allocated on loopback by the caller) and nothing is published with -p.
// - "bridge" (default elsewhere, Docker Desktop): the container scrapes host.docker.internal, which Docker Desktop
//   forwards to host loopback, and its port 9090 is published on 127.0.0.1 only.
// On Linux the host-gateway alias resolves to the bridge IP, which cannot reach sockets bound to 127.0.0.1, hence the
// split. VET_PROMETHEUS_NETWORK=host|bridge overrides the mode (for example Docker Desktop on Linux, where host
// networking is a VM's); VET_PROMETHEUS_HOST overrides the scrape host in either mode.
export function prometheusNetworkPlan({ platform = process.platform, env = process.env, listenPort = 9090 } = {}) {
  const requested = env.VET_PROMETHEUS_NETWORK;
  if (requested && requested !== "host" && requested !== "bridge") throw new Error("VET_PROMETHEUS_NETWORK must be host or bridge");
  const mode = requested || (platform === "linux" ? "host" : "bridge");
  if (mode === "host") {
    return { mode, scrapeHost: env.VET_PROMETHEUS_HOST || "127.0.0.1", publish: false,
      dockerArgs: ["--network", "host"], listenAddress: `127.0.0.1:${listenPort}`, listenPort };
  }
  return { mode, scrapeHost: env.VET_PROMETHEUS_HOST || "host.docker.internal", publish: true,
    dockerArgs: ["--add-host", "host.docker.internal:host-gateway", "-p", "127.0.0.1::9090"], listenAddress: ":9090", listenPort: null };
}

const DEFAULT_PLAN = prometheusNetworkPlan();
export const NETWORK = DEFAULT_PLAN.mode;
export const SCRAPE_HOST = DEFAULT_PLAN.scrapeHost;

async function loopbackPort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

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

// Writes the synthetic prometheus.yml and rule files to a fresh temp directory the container's user can read.
export async function writePrometheusFiles(files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-188-prom-"));
  // mkdtemp creates 0700. Docker Desktop remaps ownership, but native Linux Docker enforces host modes and the image
  // runs as nobody (65534), so the synthetic config and rules are made world-readable (they hold only test values).
  await chmod(dir, 0o755);
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), content);
    await chmod(path.join(dir, name), 0o644); // explicit: a stricter umask would otherwise leave 0600
  }
  return dir;
}

// Starts a disposable Prometheus server with the given files in /etc/prometheus (prometheus.yml plus rule files).
export async function startPrometheus(t, files) {
  const dir = await writePrometheusFiles(files);
  const plan = prometheusNetworkPlan({ listenPort: NETWORK === "host" ? await loopbackPort() : 9090 });
  const started = run("docker", ["run", "-d", "--rm", ...plan.dockerArgs,
    "-v", `${dir}:/etc/prometheus:ro`, PROMETHEUS_IMAGE, "--config.file=/etc/prometheus/prometheus.yml", "--storage.tsdb.path=/prometheus",
    `--web.listen-address=${plan.listenAddress}`]);
  if (started.status !== 0) throw new Error(`prometheus did not start: ${started.stderr}`);
  const id = started.stdout.trim();
  t.after(async () => { run("docker", ["rm", "-f", id]); await rm(dir, { recursive: true, force: true }); });
  const port = plan.publish ? /:(\d+)\s*$/m.exec(run("docker", ["port", id, "9090/tcp"]).stdout)?.[1] : plan.listenPort;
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

