// #260 unit: how the HA-04 nginx proxy container reaches the replicas on host loopback, and the proxy config generated
// from the shipped deploy/replicas-proxy.conf. Linux Docker Engine has no host.docker.internal (CI run 94: "host not
// found in upstream"), and its host-gateway alias cannot reach 127.0.0.1 listeners, so Linux uses host networking.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nginxHostRoutePlan, replicaProxyConf, sessionReplica } from "./helpers/nginxHostRoute.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shipped = await readFile(path.join(ROOT, "deploy/replicas-proxy.conf"), "utf8");

test("#301 unit AC1: one explicit session probe identifies its home on either ring", async () => {
  const id = "00899ca60123456789abcdef02468ace";
  const ports = [41011, 41012];
  const seen = [];
  for (const [upstream, home] of [["127.0.0.1:41012", 1], ["[fd00::42]:41011", 0]]) {
    assert.equal(await sessionReplica(id, ports, (header) => {
      seen.push(header);
      return { status: 200, upstream };
    }), home);
  }
  assert.deepEqual(seen, [id, id]);
});

test("#301 unit AC1: invalid sessions and unavailable or ambiguous routes cannot select a home", async () => {
  const id = "00899ca60123456789abcdef02468ace";
  const ports = [41011, 41012];
  for (const invalid of [undefined, "", " ", "not-a-session", `${id}\n`, `${id}0`]) {
    await assert.rejects(() => sessionReplica(invalid, ports, () => assert.fail("invalid IDs must never reach nginx")), /invalid issued session/i);
  }
  for (const response of [
    { status: 502, upstream: "127.0.0.1:41011" },
    { status: 200, upstream: "127.0.0.1:41011, 127.0.0.1:41012" },
    { status: 200, upstream: "127.0.0.1:41013" },
    { status: 200, upstream: "not-an-ip:41011" },
    { status: 200, upstream: undefined },
  ]) {
    await assert.rejects(() => sessionReplica(id, ports, () => response), /could not identify session replica/i);
  }
});

test("#301 unit AC1: the fixture adds only an opt-in nginx upstream trace", () => {
  const plan = nginxHostRoutePlan({ platform: "linux", env: {}, proxyPort: 41010 });
  const ports = [41011, 41012];
  const traced = replicaProxyConf(shipped, plan, ports, { traceUpstream: true });
  const trace = "    add_header X-HA04-Upstream $upstream_addr always;\n";
  assert.ok(traced.includes(trace));
  assert.equal(traced.replace(trace, ""), replicaProxyConf(shipped, plan, ports));
});

test("#260 unit AC1: Linux Docker Engine uses host networking with loopback upstreams and a loopback listener, nothing published", () => {
  const plan = nginxHostRoutePlan({ platform: "linux", env: {}, proxyPort: 41001 });
  assert.equal(plan.mode, "host");
  assert.equal(plan.upstreamHost, "127.0.0.1", "never host.docker.internal on Linux (CI run 94)");
  assert.equal(plan.listen, "127.0.0.1:41001");
  assert.deepEqual(plan.dockerArgs, ["--network", "host"]);
  assert.deepEqual(plan.probeArgs, ["--network", "host"]);
  assert.ok(!plan.dockerArgs.includes("-p"));
});

test("#260 unit AC1 and #301 AC1: Docker Desktop routes each replica through its IPv4 gateway and publishes TLS on loopback only", () => {
  const bridgeArgs = ["--add-host", "host.docker.internal:host-gateway", "--sysctl", "net.ipv6.conf.all.disable_ipv6=1"];
  for (const platform of ["darwin", "win32"]) {
    const plan = nginxHostRoutePlan({ platform, env: {}, proxyPort: 41002 });
    assert.equal(plan.mode, "bridge");
    assert.equal(plan.upstreamHost, "host.docker.internal");
    assert.equal(plan.listen, "8443");
    assert.deepEqual(plan.dockerArgs, [...bridgeArgs, "-p", "127.0.0.1:41002:8443"]);
    assert.deepEqual(plan.probeArgs, bridgeArgs);
  }
});

test("#260 unit AC1/AC2: the mode override is honoured and an unknown mode or bad proxy port is refused", () => {
  assert.equal(nginxHostRoutePlan({ platform: "linux", env: { VET_HA04_PROXY_NETWORK: "bridge" }, proxyPort: 41003 }).mode, "bridge");
  assert.equal(nginxHostRoutePlan({ platform: "darwin", env: { VET_HA04_PROXY_NETWORK: "host" }, proxyPort: 41003 }).listen, "127.0.0.1:41003");
  assert.throws(() => nginxHostRoutePlan({ platform: "linux", env: { VET_HA04_PROXY_NETWORK: "none" }, proxyPort: 41003 }), /host or bridge/);
  for (const proxyPort of [0, 65536, 1.5, "41003", undefined, -1]) {
    assert.throws(() => nginxHostRoutePlan({ platform: "linux", env: {}, proxyPort }), /port/i, String(proxyPort));
  }
});

test("#260 unit AC2: the generated config changes only the two upstream addresses and the listen address", () => {
  for (const [platform, upstream, listen] of [["linux", "127.0.0.1", "127.0.0.1:41010"], ["darwin", "host.docker.internal", "8443"]]) {
    const plan = nginxHostRoutePlan({ platform, env: {}, proxyPort: 41010 });
    const conf = replicaProxyConf(shipped, plan, [41011, 41012]);
    const before = shipped.split("\n");
    const after = conf.split("\n");
    assert.equal(after.length, before.length);
    const changed = before.flatMap((line, i) => (line === after[i] ? [] : [[line, after[i]]]));
    assert.deepEqual(changed, [
      ["    server app1:3000 max_fails=1 fail_timeout=10s;", `    server ${upstream}:41011 max_fails=1 fail_timeout=10s;`],
      ["    server app2:3000 max_fails=1 fail_timeout=10s;", `    server ${upstream}:41012 max_fails=1 fail_timeout=10s;`],
      ...(listen === "8443" ? [] : [["    listen 8443 ssl;", `    listen ${listen} ssl;`]]),
    ].filter(([a, b]) => a !== b));
    assert.doesNotMatch(conf, /app[12]:3000/);
    assert.match(conf, /hash \$vet_affinity consistent;/, "the affinity ring is untouched");
    if (platform === "linux") assert.doesNotMatch(conf, /host\.docker\.internal|0\.0\.0\.0|listen 8443/);
  }
});

test("#260 unit AC2: unsafe or unresolvable upstream configuration is refused before anything starts", () => {
  const linux = nginxHostRoutePlan({ platform: "linux", env: {}, proxyPort: 41020 });
  const desktop = nginxHostRoutePlan({ platform: "darwin", env: {}, proxyPort: 41020 });
  // Upstream host outside the mode's allowlist (a public address, a wildcard, an unmapped name, the wrong mode's host).
  for (const upstreamHost of ["0.0.0.0", "203.0.113.7", "app1", "host.docker.internal", "localhost", "", undefined]) {
    assert.throws(() => replicaProxyConf(shipped, { ...linux, upstreamHost }, [41021, 41022]), /upstream host/i, String(upstreamHost));
  }
  for (const upstreamHost of ["127.0.0.1", "0.0.0.0", "host.docker.internal.example"]) {
    assert.throws(() => replicaProxyConf(shipped, { ...desktop, upstreamHost }, [41021, 41022]), /upstream host/i, String(upstreamHost));
  }
  // Listen address beyond loopback in host mode, or a bridge publish that is not loopback-only.
  for (const listen of ["8443", "0.0.0.0:41020", "41020", "172.17.0.1:41020"]) {
    assert.throws(() => replicaProxyConf(shipped, { ...linux, listen }, [41021, 41022]), /listen/i, listen);
  }
  assert.throws(() => replicaProxyConf(shipped, { ...desktop, dockerArgs: ["--add-host", "host.docker.internal:host-gateway", "-p", "41020:8443"] }, [41021, 41022]), /publish/i);
  assert.throws(() => replicaProxyConf(shipped, { ...linux, mode: "none" }, [41021, 41022]), /mode/i);
  // Ports: invalid, duplicate, or the proxy's own.
  for (const ports of [[0, 41022], [41021, 70000], [41021, 41021], [41020, 41022], [41021], ["41021", 41022]]) {
    assert.throws(() => replicaProxyConf(shipped, linux, ports), /port/i, JSON.stringify(ports));
  }
  // A shipped file whose expected lines are missing or ambiguous is refused, not half-rewritten.
  assert.throws(() => replicaProxyConf(shipped.replace("server app2:3000 ", "server app3:3000 "), linux, [41021, 41022]), /app2/);
  assert.throws(() => replicaProxyConf(shipped.replace("    listen 8443 ssl;", "    listen 8443 ssl;\n    listen 8443 ssl;"), linux, [41021, 41022]), /listen/);
  assert.throws(() => replicaProxyConf(`${shipped}\n    server app1:3000 max_fails=1 fail_timeout=10s;\n`, linux, [41021, 41022]), /app1/);
});
