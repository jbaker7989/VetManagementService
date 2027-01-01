// #260: how the HA-04 nginx proxy container reaches replicas that listen on host loopback, the proxy config generated
// from the shipped deploy/replicas-proxy.conf, and a proxy start that refuses an unparsable or unresolved config.
// - "host" (default on Linux Docker Engine): `--network host`, so the container shares the host's loopback. Upstreams
//   are 127.0.0.1:<replica port>, nginx listens on 127.0.0.1:<proxy port> and nothing is published with -p. Linux has
//   no host.docker.internal (CI run 94: "host not found in upstream"), and its host-gateway alias is the bridge IP,
//   which cannot reach sockets bound to 127.0.0.1.
// - "bridge" (default elsewhere, Docker Desktop): upstreams are host.docker.internal:<replica port>, mapped explicitly
//   with host-gateway (Docker Desktop forwards it to host loopback); nginx listens on 8443 in the container, published
//   on 127.0.0.1 only. Disable IPv6 in this IPv4-only fixture so a dual-stack gateway still gives nginx one address
//   per replica. Otherwise an unreachable IPv6 address can consume an upstream attempt before nginx reaches IPv4.
// Replicas stay on 127.0.0.1 in both modes. VET_HA04_PROXY_NETWORK=host|bridge overrides the mode (for example Docker
// Desktop on Linux or rootless Docker, whose host network is not the runner's). Same split as OBS-03's
// prometheusNetworkPlan (test/helpers/prometheus.js).
import { spawnSync } from "node:child_process";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";

export const NGINX_IMAGE = "nginx:stable-alpine";
const RETRY_POLICY = fileURLToPath(new URL("../../deploy/replicas-retry.conf", import.meta.url));
const UPSTREAM_HOST = { host: "127.0.0.1", bridge: "host.docker.internal" };
const BRIDGE_MAPPING = ["--add-host", "host.docker.internal:host-gateway", "--sysctl", "net.ipv6.conf.all.disable_ipv6=1"];

const validPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535;

export function nginxHostRoutePlan({ platform = process.platform, env = process.env, proxyPort } = {}) {
  const requested = env.VET_HA04_PROXY_NETWORK;
  if (requested && requested !== "host" && requested !== "bridge") throw new Error("VET_HA04_PROXY_NETWORK must be host or bridge");
  if (!validPort(proxyPort)) throw new Error("proxyPort must be a TCP port from 1 to 65535");
  const mode = requested || (platform === "linux" ? "host" : "bridge");
  if (mode === "host") {
    return { mode, upstreamHost: UPSTREAM_HOST.host, listen: `127.0.0.1:${proxyPort}`, proxyPort,
      dockerArgs: ["--network", "host"], probeArgs: ["--network", "host"] };
  }
  return { mode, upstreamHost: UPSTREAM_HOST.bridge, listen: "8443", proxyPort,
    dockerArgs: [...BRIDGE_MAPPING, "-p", `127.0.0.1:${proxyPort}:8443`], probeArgs: [...BRIDGE_MAPPING] };
}

// Refuses anything but the two safe shapes above, so a hand-edited or mismatched plan never reaches Docker.
function assertSafePlan(plan) {
  if (!plan || !Object.hasOwn(UPSTREAM_HOST, plan.mode)) throw new Error("route plan mode must be host or bridge");
  if (plan.upstreamHost !== UPSTREAM_HOST[plan.mode]) {
    throw new Error(`refusing upstream host ${JSON.stringify(plan.upstreamHost)} in ${plan.mode} mode (expected ${UPSTREAM_HOST[plan.mode]})`);
  }
  if (!validPort(plan.proxyPort)) throw new Error("proxyPort must be a TCP port from 1 to 65535");
  if (plan.mode === "host") {
    if (plan.listen !== `127.0.0.1:${plan.proxyPort}`) throw new Error(`refusing listen ${JSON.stringify(plan.listen)}: host mode listens on loopback only`);
    if (JSON.stringify(plan.dockerArgs) !== JSON.stringify(["--network", "host"])) throw new Error("host mode publishes nothing and uses only --network host");
  } else {
    if (plan.listen !== "8443") throw new Error(`refusing listen ${JSON.stringify(plan.listen)}: bridge mode listens on 8443 in the container`);
    const expected = [...BRIDGE_MAPPING, "-p", `127.0.0.1:${plan.proxyPort}:8443`];
    if (JSON.stringify(plan.dockerArgs) !== JSON.stringify(expected)) throw new Error("bridge mode must publish 127.0.0.1:<proxy port>:8443 only, with the explicit host mapping");
  }
  if (JSON.stringify(plan.probeArgs) !== JSON.stringify(plan.dockerArgs.filter((_, i, all) => all[i] !== "-p" && all[i - 1] !== "-p"))) {
    throw new Error("probe arguments must match the proxy's network arguments");
  }
}

// Rewrite the fixture addresses. The optional trace reports nginx's own upstream attempts for a read-only probe.
export function replicaProxyConf(shipped, plan, upstreamPorts, { traceUpstream = false } = {}) {
  assertSafePlan(plan);
  if (!Array.isArray(upstreamPorts) || upstreamPorts.length !== 2 || !upstreamPorts.every(validPort)) {
    throw new Error("two upstream TCP ports from 1 to 65535 are required");
  }
  if (upstreamPorts[0] === upstreamPorts[1] || upstreamPorts.includes(plan.proxyPort)) {
    throw new Error("upstream ports must be distinct and differ from the proxy port");
  }
  const lines = shipped.split("\n");
  const replace = (pattern, label, rewrite) => {
    const at = lines.flatMap((line, i) => (pattern.test(line) ? [i] : []));
    if (at.length !== 1) throw new Error(`shipped proxy config must contain exactly one ${label} line (found ${at.length})`);
    lines[at[0]] = rewrite(lines[at[0]]);
  };
  for (const [index, port] of upstreamPorts.entries()) {
    const name = `app${index + 1}`;
    replace(new RegExp(`^\\s*server ${name}:3000 `), `server ${name}:3000`, (line) => line.replace(`server ${name}:3000 `, `server ${plan.upstreamHost}:${port} `));
  }
  replace(/^\s*listen\s/, "listen", (line) => {
    if (!/^\s*listen 8443 ssl;$/.test(line)) throw new Error(`unexpected shipped listen line: ${line.trim()}`);
    const listen = line.replace("listen 8443 ssl;", `listen ${plan.listen} ssl;`);
    return traceUpstream ? `${listen}\n    add_header X-HA04-Upstream $upstream_addr always;` : listen;
  });
  if (lines.some((line) => /^\s*server\s+[^\s{]+:\d+/.test(line) && !line.includes(`server ${plan.upstreamHost}:`))) {
    throw new Error("shipped proxy config has upstream servers this test does not rewrite");
  }
  return lines.join("\n");
}

// The app issues 32 lowercase hexadecimal characters. An empty header would use nginx's request-ID fallback.
export async function sessionReplica(sessionId, upstreamPorts, probe) {
  if (typeof sessionId !== "string" || sessionId.length !== 32 || /[^0-9a-f]/.test(sessionId)) {
    throw new Error("invalid issued session ID");
  }
  const { status, upstream } = await probe(sessionId);
  // $upstream_addr lists every attempt when nginx retries. Only a single known peer can establish affinity.
  const address = typeof upstream === "string" && /^(?:(\d+(?:\.\d+){3})|\[([\da-f:]+)\]):(\d+)$/i.exec(upstream);
  if (status === 200 && address && isIP(address[1] ?? address[2])) {
    const index = upstreamPorts.indexOf(Number(address[3]));
    if (index !== -1) return index;
  }
  throw new Error(`could not identify session replica (status ${status}, upstream ${JSON.stringify(upstream)})`);
}

// Parses the config with nginx itself, using the proxy's network arguments so upstream names resolve (or fail) exactly
// as they will in the proxy, then starts it. Throws with nginx's message; nothing is left running on failure.
export function startReplicaProxy({ plan, confPath, tlsDir, name, image = NGINX_IMAGE }) {
  assertSafePlan(plan);
  if (!/^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(name ?? "")) throw new Error("container name must be a simple Docker name");
  // #286: the shipped config includes its retry policy; HA-04 on its own uses deploy/replicas-retry.conf.
  const mounts = ["-v", `${confPath}:/etc/nginx/conf.d/default.conf:ro`, "-v", `${tlsDir}:/etc/nginx/vet-tls:ro`,
    "-v", `${RETRY_POLICY}:/etc/nginx/vet/replicas-retry.conf:ro`];
  const parsed = spawnSync("docker", ["run", "--rm", ...plan.probeArgs, ...mounts, image, "nginx", "-t"], { encoding: "utf8", timeout: 300_000 });
  if (parsed.status !== 0) throw new Error(`nginx -t refused the proxy config (${plan.mode} mode): ${parsed.stderr || parsed.error?.message}`);
  const started = spawnSync("docker", ["run", "-d", "--rm", "--name", name, ...plan.dockerArgs, ...mounts, image], { encoding: "utf8", timeout: 120_000 });
  if (started.status !== 0) {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    throw new Error(`nginx proxy did not start (${plan.mode} mode): ${started.stderr || started.error?.message}`);
  }
  return { name, stop: () => { spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" }); } };
}
