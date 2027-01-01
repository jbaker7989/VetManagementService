// #260 integration (Docker boundary): the generated HA-04 proxy config in a real nginx:stable-alpine container, with
// this platform's route plan, reaches two HTTP listeners bound to 127.0.0.1 on the host, over TLS and both upstreams.
// An upstream name the container cannot resolve is refused by nginx's parser before any proxy starts. Needs Docker and
// openssl. Synthetic responses only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { request } from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nginxHostRoutePlan, replicaProxyConf, sessionReplica, startReplicaProxy } from "./helpers/nginxHostRoute.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const has = (command, args) => { try { return spawnSync(command, args, { stdio: "ignore", timeout: 20000 }).status === 0; } catch { return false; } };
const ready = has("docker", ["info"]) && has("openssl", ["version"]);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
async function writeTls(directory) {
  const tls = path.join(directory, "tls");
  await mkdir(tls);
  await writeFile(path.join(tls, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-config", path.join(tls, "openssl.cnf"),
    "-keyout", path.join(tls, "localhost-key.pem"), "-out", path.join(tls, "localhost.pem")], { stdio: "pipe" });
  return tls;
}

if (ready) {
  test("#301 integration AC1/AC2: nginx reports the explicit session home, fails over, and selects on a changed ring", { timeout: 180_000 }, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "vet-301-int-"));
    const upstreams = [];
    let proxy;
    t.after(async () => {
      proxy?.stop();
      await Promise.all(upstreams.map(({ server }) => new Promise((resolve) => server.close(resolve))));
      await rm(directory, { recursive: true, force: true });
    });
    const tlsDir = await writeTls(directory);
    const ca = await readFile(path.join(tlsDir, "localhost.pem"));
    for (const replica of ["one", "two", "replacement"]) {
      const server = http.createServer((_req, res) => res.end(replica));
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      upstreams.push({ replica, server, port: server.address().port });
    }

    const proxyPort = await freePort();
    const plan = nginxHostRoutePlan({ proxyPort });
    const shipped = await readFile(path.join(ROOT, "deploy/replicas-proxy.conf"), "utf8");
    const confPath = path.join(directory, "proxy.conf");
    const name = `vet-301-int-${randomUUID().slice(0, 8)}`;
    const get = (session, cookie) => new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", servername: "localhost", port: proxyPort, path: "/livez", ca,
        signal: AbortSignal.timeout(5000), headers: { ...(session === undefined ? {} : { "X-Vet-Session": session }), ...(cookie ? { Cookie: cookie } : {}) } },
      async (res) => {
        try {
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          resolve({ status: res.statusCode, upstream: res.headers["x-ha04-upstream"], text: Buffer.concat(chunks).toString() });
        } catch (err) { reject(err); }
      });
      req.on("error", reject);
      req.end();
    });
    const start = async (ports) => {
      await writeFile(confPath, replicaProxyConf(shipped, plan, ports, { traceUpstream: true }));
      proxy = startReplicaProxy({ plan, confPath, tlsDir, name });
      for (let i = 0; i < 100; i++) {
        if ((await get().catch(() => null))?.status === 200) return;
        await pause(100);
      }
      assert.fail("the proxy never answered its startup probe");
    };

    const [one, two, replacement] = upstreams;
    const ports = [one.port, two.port];
    await start(ports);
    const session = "00899ca60123456789abcdef02468ace";
    const direct = await get(session);
    assert.equal(direct.status, 200);
    assert.match(direct.upstream ?? "", /:\d+$/, "real nginx reports its chosen upstream");
    const index = await sessionReplica(session, ports, () => direct);
    const home = upstreams[index];
    const survivor = upstreams[1 - index];
    assert.equal(direct.text, home.replica);
    const competingCookie = `vet_affinity=127.0.0.1:${survivor.port}`;
    assert.deepEqual(await get(session, competingCookie), direct, "the explicit session header controls affinity when a cookie points elsewhere");

    await new Promise((resolve) => home.server.close(resolve));
    const failedOver = await get(session, competingCookie);
    assert.equal(failedOver.status, 200);
    assert.equal(failedOver.text, survivor.replica, "the unavailable home is bypassed for this GET");
    await assert.rejects(() => sessionReplica(session, ports, () => failedOver), /could not identify session replica/i,
      "a survivor reached through an upstream retry is not a new session home");

    proxy.stop();
    assert.notEqual(spawnSync("docker", ["inspect", name], { stdio: "ignore" }).status, 0, "the first proxy was removed before startup on the changed ring");
    const changed = [survivor, replacement];
    const changedPorts = changed.map(({ port }) => port);
    await start(changedPorts);
    const rehomed = await get(session, competingCookie);
    assert.notEqual(rehomed.upstream, direct.upstream);
    const newHome = await sessionReplica(session, changedPorts, () => rehomed);
    assert.equal(rehomed.text, changed[newHome].replica);
  });

  test("#260 integration AC1/AC3: the proxy container reaches both loopback host listeners through the generated config", { timeout: 180_000 }, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "vet-260-int-"));
    const cleanups = [];
    t.after(async () => { for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {}); await rm(directory, { recursive: true, force: true }); });

    // Two host listeners on loopback only, each answering with its own synthetic name and the Host it was sent.
    const ports = [await freePort(), await freePort()];
    for (const [index, port] of ports.entries()) {
      const server = http.createServer((req, res) => res.end(JSON.stringify({ upstream: `synthetic-${index}`, host: req.headers.host })));
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
      assert.equal(server.address().address, "127.0.0.1");
      cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    }

    const proxyPort = await freePort();
    const plan = nginxHostRoutePlan({ proxyPort });
    const conf = replicaProxyConf(await readFile(path.join(ROOT, "deploy/replicas-proxy.conf"), "utf8"), plan, ports);
    const confPath = path.join(directory, "proxy.conf");
    await writeFile(confPath, conf);
    const tlsDir = await writeTls(directory);
    const ca = await readFile(path.join(tlsDir, "localhost.pem"));
    const proxy = startReplicaProxy({ plan, confPath, tlsDir, name: `vet-260-int-${randomUUID().slice(0, 8)}` });
    cleanups.push(async () => proxy.stop());

    const get = (session) => new Promise((resolve) => {
      const req = request({ hostname: "127.0.0.1", servername: "localhost", port: proxyPort, path: "/livez", ca, signal: AbortSignal.timeout(5000),
        headers: { Host: `localhost:${proxyPort}`, ...(session ? { "X-Vet-Session": session } : {}) } }, async (res) => {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString() });
      });
      req.on("error", () => resolve({ status: 0, text: "" }));
      req.end();
    });
    let first;
    for (let i = 0; i < 100 && first?.status !== 200; i++) { first = await get(); if (first.status !== 200) await pause(100); }
    assert.equal(first.status, 200, `proxy never answered (${plan.mode} mode): ${first.text}`);

    // Both upstreams are reached through the ring; the browser's Host passes through unchanged.
    const seen = new Set();
    for (let i = 0; i < 40 && seen.size < 2; i++) {
      const response = await get(randomUUID());
      assert.equal(response.status, 200, response.text);
      const body = JSON.parse(response.text);
      assert.equal(body.host, `localhost:${proxyPort}`);
      seen.add(body.upstream);
    }
    assert.deepEqual([...seen].sort(), ["synthetic-0", "synthetic-1"], `both host listeners reached in ${plan.mode} mode`);
  });

  test("#260 integration AC3: an upstream the container cannot resolve is refused by nginx -t and no proxy is left running", { timeout: 120_000 }, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "vet-260-int-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const proxyPort = await freePort();
    const plan = nginxHostRoutePlan({ proxyPort });
    const good = replicaProxyConf(await readFile(path.join(ROOT, "deploy/replicas-proxy.conf"), "utf8"), plan, [await freePort(), await freePort()], { traceUpstream: true });
    // Bypasses the generator's allowlist on purpose: the CI run 94 shape, an upstream name with no mapping.
    const unresolved = good.replace(new RegExp(`server ${plan.upstreamHost.replaceAll(".", "\\.")}:`), "server vet-260-unmapped.invalid:");
    assert.notEqual(unresolved, good);
    const confPath = path.join(directory, "proxy.conf");
    await writeFile(confPath, unresolved);
    const tlsDir = await writeTls(directory);
    const name = `vet-260-int-${randomUUID().slice(0, 8)}`;
    assert.throws(() => startReplicaProxy({ plan, confPath, tlsDir, name }), /host not found in upstream "vet-260-unmapped\.invalid/);
    assert.notEqual(spawnSync("docker", ["inspect", name], { stdio: "ignore" }).status, 0, "no proxy container was started");
  });
} else {
  test("#260 integration skipped: needs Docker and openssl", { skip: true }, () => {});
}
