import { availablePort, proxyRequest } from "../helpers/https-proxy.js";
import { probe } from "../helpers/probe.js";
import { createSharedGroupDir, writeSharedGroupFile } from "../helpers/shared-group-dir.js";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const runId = `vet-agent-test-${process.pid}-${randomBytes(4).toString("hex")}`;
const image = `${runId}:phase-a`;
const project = runId;
const apiKey = `docker-qa-${randomBytes(12).toString("hex")}`;
const hasDaemon = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
let tempDir;
let envFile;

function docker(args, options = {}) {
  return execFileSync("docker", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function dockerResult(args) {
  const result = spawnSync("docker", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return `${result.stdout || ""}${result.stderr || ""}`;
}

function inspect(name) {
  return JSON.parse(docker(["inspect", name]))[0];
}

function labeledRunArgs(name) {
  // #190: these containers run without staff OIDC, so they are explicitly development (the image default is production).
  return ["run", "-d", "--name", name, "--label", `vet-agent-test=${runId}`, "-e", "VET_MODE=development"];
}

// Files the app creates in a shared-group fixture (e.g. node-owned 0755 backup directories) can only be
// removed by the identity that created them, so cleanup runs as the image's node user before the host rm.
async function removeSharedGroupFixture(fixture, directory) {
  try {
    docker(["run", "--rm", "--label", `vet-agent-test=${runId}`, ...fixture.runArgs, "-v", `${fixture.dir}:/mnt/fixture`,
      "--entrypoint", "find", image, "/mnt/fixture", "-mindepth", "1", "-delete"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function waitFor(check, message, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    try {
      lastValue = await check();
      if (lastValue) return lastValue;
    } catch (error) {
      lastValue = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`${message}; last result: ${lastValue}`);
}

async function startApp(name, publishPort = false) {
  const args = labeledRunArgs(name);
  args.push("--env-file", envFile);
  if (publishPort) args.push("-p", "127.0.0.1::3000");
  args.push(image);
  docker(args);
  await waitFor(
    () => inspect(name).State.Health?.Status === "healthy",
    `${name} did not become healthy`,
  );
  return inspect(name);
}

async function cleanupByLabel() {
  for (const resource of ["container", "volume", "network"]) {
    const listFlags = resource === "container" ? "-aq" : "-q";
    const ids = docker([resource, "ls", listFlags, "--filter", `label=vet-agent-test=${runId}`])
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    if (ids.length) {
      const flags = resource === "container" ? ["-f", "-v"] : resource === "volume" ? ["-f"] : [];
      docker([resource, "rm", ...flags, ...ids]);
    }
  }
  const images = docker(["image", "ls", "-aq", "--filter", `label=vet-agent-test=${runId}`])
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (images.length) docker(["image", "rm", "-f", ...images]);
  try {
    docker(["image", "rm", "-f", image]);
  } catch {}
}

if (!hasDaemon) {
  console.log("SKIP Docker tier: docker info failed; no usable Docker daemon is available.");
}

describe("DEVOPS-001 Docker acceptance", { skip: !hasDaemon, concurrency: false }, () => {

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), `${runId}-`));
    envFile = path.join(tempDir, "runtime.env");
    await writeFile(
      envFile,
      `OPENROUTER_API_KEY=${apiKey}\nHOST=0.0.0.0\nALLOW_PUBLIC_BIND=true\nALLOWED_ORIGINS=http://127.0.0.1:3000\nVET_MODE=development\n`,
    );
    docker(["build", "--label", `vet-agent-test=${runId}`, "-t", image, "."]);
  });

  after(async () => {
    await cleanupByLabel();
    const remaining = docker([
      "volume", "ls", "-q", "--filter", `label=vet-agent-test=${runId}`,
    ]).trim();
    assert.equal(remaining, "", "test volumes remain after cleanup");
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("Story 1: runs as non-root", () => {
    const metadata = JSON.parse(docker(["image", "inspect", image]))[0];
    assert.equal(metadata.Config.User, "node");
    assert.notEqual(docker([
      "run", "--rm", "--entrypoint", "sh", image, "-c", "id -u",
    ]).trim(), "0");
  });

  it("Story 1: excludes development and secret files", () => {
    const files = docker([
      "run", "--rm", "--entrypoint", "sh", image,
      "-c", "find /app -maxdepth 2 -print",
    ]).split("\n");
    for (const forbidden of [
      "/app/test", "/app/docs", "/app/.git", "/app/.env", "/app/node_modules/@types",
    ]) {
      assert.ok(!files.includes(forbidden), `${forbidden} was included in the image`);
    }
  });

  it("#167/#163: the image carries the four reviewed specialist policies, without recordings, reports or secrets", async () => {
    // The gate loads each draft agent's fixed cases and thresholds at runtime (lib/eval/specialistReport.js), and the
    // bill suite reads its fee schedule at import: all must be in the image, identical to the reviewed tree.
    const minimums = { triage: 20, "bill-draft": 15, "visit-summary": 15, "owner-reminder": 10 };
    const reviewed = {};
    const policyFiles = ["eval/specialists/bill-draft/fee-schedule.json"];
    for (const id of Object.keys(minimums)) {
      const base = `eval/specialists/${id}`;
      const cases = (await readdir(path.join(root, base, "cases"))).filter((name) => name.endsWith(".json")).sort();
      const thresholdsPath = `${base}/thresholds.json`;
      const casePaths = cases.map((name) => `${base}/cases/${name}`);
      policyFiles.push(thresholdsPath, ...casePaths);
      reviewed[id] = {
        caseIds: await Promise.all(casePaths.map(async (file) => JSON.parse(await readFile(path.join(root, file), "utf8")).id)),
        thresholds: JSON.parse(await readFile(path.join(root, thresholdsPath), "utf8")),
      };
    }
    const script = `import { createHash } from 'node:crypto';
      import { readFile } from 'node:fs/promises';
      const { SPECIALIST_SUITES } = await import('./lib/eval/specialists/index.js');
      const { loadSpecialistPolicy } = await import('./lib/eval/specialistReport.js');
      const policies = {};
      for (const [id, suite] of Object.entries(SPECIALIST_SUITES)) {
        const { caseIds, thresholds } = await loadSpecialistPolicy(suite);
        policies[id] = { caseIds, thresholds };
      }
      const digests = {};
      for (const file of ${JSON.stringify(policyFiles)}) digests[file] = createHash('sha256').update(await readFile(file)).digest('hex');
      console.log(JSON.stringify({ policies, digests }));`;
    const deployed = JSON.parse(docker(["run", "--rm", "--label", `vet-agent-test=${runId}`, "--entrypoint", "node", image, "--input-type=module", "-e", script]).trim());
    assert.deepEqual(deployed.policies, reviewed);
    for (const [id, minimum] of Object.entries(minimums)) {
      assert.ok(deployed.policies[id].caseIds.length >= minimum, `${id}: ${deployed.policies[id].caseIds.length} cases in the image`);
    }
    // The runner intentionally has no host node_modules. Compare deployed assets with built-in filesystem and hashing APIs.
    for (const file of policyFiles) {
      const digest = createHash("sha256").update(await readFile(path.join(root, file))).digest("hex");
      assert.equal(deployed.digests[file], digest, `${file} differs from the reviewed tree`);
    }
    // Only the policy assets: no replay recordings, eval reports or captures, and nothing secret.
    const files = docker(["run", "--rm", "--label", `vet-agent-test=${runId}`, "--entrypoint", "find", image, "/app/eval", "-print"]).split("\n").filter(Boolean);
    assert.ok(files.includes("/app/eval/specialists/bill-draft/fee-schedule.json"));
    for (const file of files) {
      assert.ok(file === "/app/eval" || file.startsWith("/app/eval/specialists"), `${file} is outside the specialist policies`);
      assert.doesNotMatch(file, /\/recordings(\/|$)|\/reports(\/|$)|\/captures(\/|$)|\.env|secret|key/i, `${file} was included in the image`);
    }
  });

  it("Story 2: declares persistent data volume", () => {
    const metadata = JSON.parse(docker(["image", "inspect", image]))[0];
    assert.ok(metadata.Config.Volumes["/app/agent-home/memory"]);
  });

  it("Story 2: preserves data across down and up, then removes it with down -v", async () => {
    const baseConfig = JSON.parse(docker([
      "compose", "-f", path.join(root, "docker-compose.yml"), "config", "--format", "json",
    ]));
    assert.equal(baseConfig.services.app.ports[0].host_ip, "127.0.0.1");
    assert.equal(baseConfig.services.app.ports[0].published, "3000");

    const safeConfig = structuredClone(baseConfig);
    safeConfig.services.app.ports = [{ target: 3000, published: "0", host_ip: "127.0.0.1" }];
    safeConfig.services.app.image = image;
    delete safeConfig.services.app.build;
    // #136: the optional migrate dependency (postgres profile) is not rendered, so a flattened file drops it.
    delete safeConfig.services.app.depends_on?.migrate;
    safeConfig.services.app.labels = { ...safeConfig.services.app.labels, "vet-agent-test": runId };
    safeConfig.volumes["vet-memory"].labels = {
      ...safeConfig.volumes["vet-memory"].labels,
      "vet-agent-test": runId,
    };
    safeConfig.networks.default.labels = {
      ...safeConfig.networks.default.labels,
      "vet-agent-test": runId,
    };
    const composeFile = path.join(tempDir, "compose-safe.json");
    await writeFile(composeFile, JSON.stringify(safeConfig));
    const compose = ["compose", "-p", project, "-f", composeFile];

    docker([...compose, "up", "-d", "--wait"]);
    const appId = docker([...compose, "ps", "-q", "app"]).trim();
    docker(["exec", appId, "sh", "-c", "printf persisted > /app/agent-home/memory/qa-marker"]);
    docker([...compose, "down"]);
    docker([...compose, "up", "-d", "--wait"]);
    const restartedId = docker([...compose, "ps", "-q", "app"]).trim();
    assert.equal(docker(["exec", restartedId, "cat", "/app/agent-home/memory/qa-marker"]).trim(), "persisted");
    docker([...compose, "down", "-v"]);

    const volumes = docker(["volume", "ls", "-q", "--filter", `label=vet-agent-test=${runId}`]);
    assert.equal(volumes.trim(), "", "down -v should remove the labeled data volume");
  });

  it("Story 2: dev override enables watch mode and source bind mount", () => {
    const devConfig = JSON.parse(docker([
      "compose",
      "-f", path.join(root, "docker-compose.yml"),
      "-f", path.join(root, "docker-compose.dev.yml"),
      "config", "--format", "json",
    ]));
    assert.deepEqual(devConfig.services.app.command, ["node", "--watch", "server.js"]);
    assert.ok(devConfig.services.app.volumes.some((volume) => volume.type === "bind" && volume.target === "/app"));
  });

  it("Story 3: starts healthy and serves health endpoint", async () => {
    const name = `${runId}-health`;
    const app = await startApp(name, true);
    assert.equal(docker(["exec", name, "printenv", "OPENROUTER_API_KEY"]).trim(), apiKey);
    const hostPort = app.NetworkSettings.Ports["3000/tcp"][0].HostPort;
    const response = await probe(hostPort);
    assert.equal(response.status, 200);
    const health = await response.json();
    // #102: readiness also reports the FDA catalog's age; deploy probes only use the status code.
    assert.equal(health.status, "ok");
    assert.deepEqual(Object.keys(health).sort(), ["catalog", "status"]);
    assert.match(health.catalog.version, /^\d{4}-\d{2}$/);
    assert.equal(health.catalog.blocked, false);
  });

  it("Story 3: SIGTERM exits cleanly", async () => {
    const name = `${runId}-term`;
    await startApp(name);
    docker(["stop", "--time", "15", name]);
    const app = inspect(name);
    assert.equal(app.State.ExitCode, 0);
    assert.match(docker(["logs", name]), /shutdown: complete/);
  });

  it("#137: volume uses database binding and explicit JSON exports", async () => {
    const name = `${runId}-db04`;
    await startApp(name);
    const seed = `import { createStore } from './lib/store.js';
      import { readdir } from 'node:fs/promises';
      const dir = '/app/agent-home/memory';
      const store = createStore({ patientsPath: dir + '/patients.json', visitsPath: dir + '/visits.json' });
      await store.bindClinic('synthetic');
      const patient = await store.upsertPatient({ name: 'Synthetic', species: 'cat' });
      await store.upsertVisit({ patientId: patient.id });
      console.log(JSON.stringify({ files: await readdir(dir), binding: await store.getClinicBinding() }));
      await store.close();`;
    const result = JSON.parse(docker(['exec', name, 'node', '--input-type=module', '-e', seed]).trim());
    assert.equal(result.binding.authorityClinicId, 'synthetic');
    for (const file of ['patients.json', 'visits.json', '.clinic-id']) assert.equal(result.files.includes(file), false, file);
    docker(['exec', name, 'npm', 'run', 'export', '--', '--format', 'json', '--out', '/tmp/db04-export']);
    const verify = `import { readFile } from 'node:fs/promises';
      const counts = [];
      for (const name of ['patients', 'visits']) counts.push(JSON.parse(await readFile('/tmp/db04-export/' + name + '.json', 'utf8')).length);
      console.log(JSON.stringify(counts));`;
    assert.deepEqual(JSON.parse(docker(['exec', name, 'node', '--input-type=module', '-e', verify]).trim()), [1, 1]);
  });

  it("Story 3: SIGINT exits cleanly", async () => {
    const name = `${runId}-int`;
    await startApp(name);
    docker(["kill", "--signal=SIGINT", name]);
    await waitFor(() => inspect(name).State.Status === "exited", "SIGINT did not stop container");
    assert.equal(inspect(name).State.ExitCode, 0);
    assert.match(docker(["logs", name]), /shutdown: complete/);
  });

  it("Story 7: runtime key is present but absent from image metadata and layers", async () => {
    const name = `${runId}-secret`;
    await startApp(name);
    assert.equal(docker(["exec", name, "printenv", "OPENROUTER_API_KEY"]).trim(), apiKey);

    const inspectData = docker(["image", "inspect", image]);
    const history = docker(["history", "--no-trunc", image]);
    assert.ok(!inspectData.includes(apiKey), "runtime key appears in image config");
    assert.ok(!history.includes(apiKey), "runtime key appears in image history");

    const archive = path.join(tempDir, "image.tar");
    docker(["image", "save", "-o", archive, image]);
    const manifest = execFileSync("tar", ["-xOf", archive, "manifest.json"], { encoding: "utf8" });
    const layers = JSON.parse(manifest)[0].Layers;
    for (const layer of layers) {
      const compressedLayer = execFileSync("tar", ["-xOf", archive, layer], {
        maxBuffer: 256 * 1024 * 1024,
      });
      const isGzip = compressedLayer[0] === 0x1f && compressedLayer[1] === 0x8b;
      const layerContents = isGzip
        ? gunzipSync(compressedLayer, { maxOutputLength: 512 * 1024 * 1024 })
        : compressedLayer;
      assert.ok(!layerContents.includes(Buffer.from(apiKey)), `runtime key appears in layer ${layer}`);
    }
  });

  it("Story 8: image fits the 650 MB budget and has expected launch config", () => {
    const metadata = JSON.parse(docker(["image", "inspect", image]))[0];
    const sizeMb = metadata.Size / 1_000_000;
    console.log(`Story 8 measured image size: ${sizeMb.toFixed(1)} MB (650 MB budget).`);
    assert.ok(metadata.Size <= 650_000_000, `image is ${sizeMb.toFixed(1)} MB`);
    assert.deepEqual(metadata.Config.Cmd, ["node", "server.js"]);
    assert.ok(metadata.Config.ExposedPorts["3000/tcp"]);
    assert.ok(!metadata.Config.Env.some((entry) => entry.startsWith("OPENROUTER_API_KEY=")));
  });

  it("Story 8: reuses npm ci layer after only public file changes", async () => {
    const context = path.join(tempDir, "cache-context");
    await cp(root, context, {
      recursive: true,
      filter: (source) => !source.includes(`${path.sep}.git`) && !source.includes(`${path.sep}node_modules`),
    });
    const publicDir = path.join(context, "public");
    const publicFiles = (await readdir(publicDir)).filter((name) => name.endsWith(".js"));
    assert.ok(publicFiles.length > 0, "public directory has no JavaScript file to touch");
    const publicFile = path.join(publicDir, publicFiles[0]);
    const original = await readFile(publicFile, "utf8");
    await writeFile(publicFile, `${original}\n// cache regression probe\n`);

    const output = dockerResult([
      "build", "--progress=plain", "--label", `vet-agent-test=${runId}`,
      "-t", `${runId}:cache-check`, context,
    ]);
    assert.match(output, /\[deps [^\]]+\] RUN npm ci[^\n]*\n[^\n]*CACHED/i);
    const cachedImage = JSON.parse(docker(["image", "inspect", `${runId}:cache-check`]))[0];
    assert.ok(cachedImage.Size <= 650_000_000);
  });

  it("Story 10: app logs go to Docker and it creates no .log files", async () => {
    const name = `${runId}-logs`;
    const app = await startApp(name, true);
    const beforeRequest = docker(["diff", name]);
    const hostPort = app.NetworkSettings.Ports["3000/tcp"][0].HostPort;
    const response = await probe(hostPort);
    assert.equal(response.status, 200);
    const changes = docker(["diff", name]);
    const logChanges = changes.split(/\r?\n/).filter((line) => /\.log(?:$|\/)/i.test(line));
    assert.deepEqual(logChanges, [], `container added or changed log paths (before: ${beforeRequest})`);
    assert.match(docker(["logs", name]), /^\d{4}-\d\d-\d\dT[\d:.]+Z Vet clinic agent front end running/m);
  });
  it("SEC-002: read-only clinic storage keeps the app live but unavailable for traffic", async () => {
    const directory = await mkdtemp(path.join(tempDir, "readonly-"));
    const name = `${runId}-readonly`;
    docker([...labeledRunArgs(name), "-v", `${directory}:/app/agent-home/memory:ro`,
      "-e", "HOST=0.0.0.0", "-e", "ALLOW_PUBLIC_BIND=true", "-e", "ALLOWED_ORIGINS=http://127.0.0.1:3000", image]);
    const status = (route) => docker(["exec", name, "node", "-e",
      `fetch("http://127.0.0.1:3000${route}").then(r => console.log(r.status))`]).trim();
    await waitFor(() => status("/livez") === "200", "read-only instance did not become live");
    assert.equal(status("/readyz"), "503");
  });

  it("SEC-002: local HTTPS proxy exposes only the proxy and preserves browser, machine, and probe access", async () => {
    const port = await availablePort();
    const certDir = await mkdtemp(path.join(tempDir, "proxy-tls-"));
    const configPath = path.join(certDir, "openssl.cnf");
    const certPath = path.join(certDir, "localhost.pem");
    const keyPath = path.join(certDir, "localhost-key.pem");
    await writeFile(configPath, "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost\n");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
      "-config", configPath, "-keyout", keyPath, "-out", certPath], { stdio: "pipe" });
    const ca = await readFile(certPath);
    const appImageOverride = path.join(tempDir, "proxy-test.json");
    const token = randomBytes(32).toString("base64url");
    await writeFile(appImageOverride, JSON.stringify({ services: {
      app: { image, pull_policy: "never", environment: { VET_API_CLIENTS: JSON.stringify([{
        id: "qa", sha256: createHash("sha256").update(token).digest("hex"), permissions: ["read"],
      }]) } },
      proxy: { labels: { "vet-agent-test": runId } },
    }, networks: { default: { ipam: { config: [{ subnet: "10.237.191.0/24" }] } } } }));
    const compose = ["compose", "-p", `${project}-proxy`, "-f", "docker-compose.yml", "-f", "docker-compose.proxy.yml", "-f", appImageOverride];
    const options = { env: { ...process.env, VET_PROXY_CERT_DIR: certDir, VET_PROXY_PORT: String(port) } };
    try {
      const config = JSON.parse(docker([...compose, "config", "--format", "json"], options));
      assert.deepEqual(config.services.app.ports ?? [], []);
      assert.equal(config.services.proxy.ports[0].host_ip, "127.0.0.1");
      docker([...compose, "up", "-d", "--wait", "--no-build"], options);
      const call = (route, params) => proxyRequest(port, ca, route, params);
      assert.equal((await call("/readyz")).status, 200);
      // #191 SEC-03b: forwarded app responses keep one copy of the app's policy, and HSTS comes from the TLS proxy;
      // a response the proxy owns (its own 413) carries the same policy.
      // Expected values come from the proxy's fallback maps; test/security-headers-integration.test.js pins those to
      // lib/securityHeaders.js (Docker tests import no app modules).
      const proxyConf = await readFile(path.join(root, "deploy/local-proxy.conf"), "utf8");
      const policy = Object.fromEntries([...proxyConf.matchAll(/map \$upstream_http_(\w+) \$\w+ \{\s*"" "([^"]*)";/g)]
        .map(([, name, value]) => [name.replaceAll("_", "-"), value]));
      assert.equal(Object.keys(policy).length, 6, "six fallback headers in the proxy config");
      const assertProxyPolicy = (response, label) => {
        for (const [name, value] of Object.entries(policy)) assert.equal(response.headers[name.toLowerCase()], value, `${label}: ${name}`);
      };
      for (const route of ["/", "/app.js", "/api/patients", "/no-such-page"]) assertProxyPolicy(await call(route), `proxied ${route}`);
      const tooLarge = await call("/api/upload", { method: "POST", json: { content: "x".repeat(1024 * 1024 + 1) } });
      assert.equal(tooLarge.status, 413);
      assert.match(tooLarge.body, /nginx/i, "the proxy, not the app, owned the 413");
      assertProxyPolicy(tooLarge, "proxy-owned 413");
      assert.equal((await call("/api/patients")).status, 403);
      assert.equal((await call("/api/patients", { headers: { Authorization: `Bearer ${token}` } })).status, 200);
      assert.equal((await call("/api/patients", { headers: { Host: "unconfigured.test", Authorization: `Bearer ${token}` } })).status, 403);
      const headers = { Origin: `https://localhost:${port}`, "X-Requested-With": "vet-agent" };
      const browserBasic = { ...headers, Authorization: "Basic Zml4dHVyZTpmaXh0dXJl" };
      assert.equal((await call("/api/patients", { headers: browserBasic })).status, 200);
      assert.equal((await call("/api/patients", { headers: { ...browserBasic, Origin: "https://other.test" } })).status, 403);
      assert.equal((await call("/api/patients", { headers: { ...headers, Authorization: "Bearer invalid" } })).status, 401);
      const session = await call("/api/session", { method: "POST", headers: browserBasic, json: {} });
      assert.equal(session.status, 200);
      const unavailable = await call("/api/actions?sessionId=unavailable", { headers: browserBasic });
      assert.equal(unavailable.status, 403);
      assert.equal(JSON.parse(unavailable.body).code, "SESSION_UNAVAILABLE");
      const replacement = await call("/api/session", { method: "POST", headers: browserBasic, json: { sessionId: "unavailable" } });
      assert.equal(replacement.status, 200);
      const { sessionId: replacementId } = JSON.parse(replacement.body);
      const queue = await call(`/api/actions?sessionId=${replacementId}`, { headers: browserBasic });
      assert.equal(queue.status, 200);
      assert.deepEqual(JSON.parse(queue.body), []);
      const upload = await call("/api/upload", {
        method: "POST",
        headers,
        json: { sessionId: JSON.parse(session.body).sessionId, filename: "qa.csv", content: "name,species\nQA Cat,cat" },
      });
      assert.equal(upload.status, 200);
      assert.match(upload.headers["content-type"], /ndjson/);
      assert.ok(upload.body.trim().split("\n").map(JSON.parse).some(({ type }) => type === "preview"));

      const serviceId = (name) => docker([...compose, "ps", "-q", name], options).trim();
      const proxy = serviceId("proxy");
      const oldApp = inspect(serviceId("app"));
      const [network, endpoint] = Object.entries(oldApp.NetworkSettings.Networks)[0];
      docker([...compose, "rm", "-s", "-f", "app"], options);
      // Replace the old address with a harmless container so Docker assigns a different one to the app.
      const placeholder = docker([...labeledRunArgs(`${runId}-old-address`), "--network", network, "--ip", endpoint.IPAddress,
        "--entrypoint", "sleep", image, "120"]).trim();
      try {
        docker([...compose, "up", "-d", "--wait", "--no-build", "app"], options);
        assert.notEqual(inspect(serviceId("app")).NetworkSettings.Networks[network].IPAddress, endpoint.IPAddress);
        assert.equal(serviceId("proxy"), proxy);
        await waitFor(async () => (await call("/readyz")).status === 200, "original proxy did not find the replacement app", 20000);
      } finally {
        docker(["rm", "-f", placeholder]);
      }
    } finally {
      docker([...compose, "down", "-v"], options);
    }
  });

  it("PR26: bind-mounted clinic storage fixture is writable by the image's node user only through the shared group", async (t) => {
    const directory = await mkdtemp(path.join(tempDir, "fixture-permissions-"));
    const fixture = await createSharedGroupDir(path.join(directory, "memory"));
    t.after(() => removeSharedGroupFixture(fixture, directory));
    await writeSharedGroupFile(fixture, "permission-probe.txt", "[]");
    const probeScript = "set -e; id -un; cat /mnt/memory/permission-probe.txt; echo; touch /mnt/memory/created-by-container; " +
      "printf repaired > /mnt/memory/permission-probe.txt; ls -ld /mnt/memory | cut -c1-10";
    const output = docker(["run", "--rm", "--label", `vet-agent-test=${runId}`, ...fixture.runArgs,
      "-v", `${fixture.dir}:/mnt/memory`, "--entrypoint", "sh", image, "-c", probeScript]).trim().split("\n");
    assert.deepEqual(output, ["node", "[]", "drwxrws---"], "container must run as node and reach storage via the shared group");
    assert.equal(await readFile(path.join(fixture.dir, "permission-probe.txt"), "utf8"), "repaired");
    // The host repair/cleanup identity can still remove files the container created.
    await rm(path.join(fixture.dir, "created-by-container"));
    if (process.platform === "linux") {
      // Without the shared group, Linux bind-mount ownership is enforced: this is the PR #26 CI failure mode.
      const denied = spawnSync("docker", ["run", "--rm", "--label", `vet-agent-test=${runId}`, "-v", `${fixture.dir}:/mnt/memory`,
        "--entrypoint", "sh", image, "-c", "touch /mnt/memory/denied"], { encoding: "utf8" });
      assert.notEqual(denied.status, 0, "node wrote a host directory without the shared group; fixture would not test permissions");
      assert.match(denied.stderr, /Permission denied/);
    }
  });

  it("SEC-002: readiness detects malformed persisted rows and recovers after volume repair", async (t) => {
    const directory = await mkdtemp(path.join(tempDir, "malformed-volume-"));
    const name = `${runId}-malformed`;
    // Shared group, not world-writable: the image's node user must be able to create the SQLite authority
    // so 503 reflects the malformed rows, not an unwritable Linux bind mount.
    const fixture = await createSharedGroupDir(path.join(directory, "memory"));
    const memory = fixture.dir;
    // #209: startup never reads legacy JSON, so the malformed row is written into the persisted authority itself.
    const sqlite = (statement) => docker(["exec", name, "node", "--input-type=module", "-e",
      `import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync('/app/agent-home/memory/vetscribe.sqlite'); ${statement}; db.close();`]);
    t.after(() => removeSharedGroupFixture(fixture, directory));
    try {
      docker([...labeledRunArgs(name), "--env-file", envFile, "-e", "HOST=0.0.0.0", "-e", "ALLOW_PUBLIC_BIND=true",
        "-e", "ALLOWED_ORIGINS=http://127.0.0.1:3000", ...fixture.runArgs, "-v", `${memory}:/app/agent-home/memory`, "-p", "127.0.0.1::3000", image]);
      const container = await waitFor(() => {
        const current = inspect(name);
        const published = current.NetworkSettings.Ports["3000/tcp"]?.[0]?.HostPort;
        return published ? { current, port: published } : null;
      }, "malformed-data container did not start");
      await waitFor(async () => {
        try { return (await probe(container.port)).status === 200; } catch { return false; }
      }, "the fresh volume did not become ready");
      sqlite(`db.prepare("INSERT INTO records (collection, id, position, data) VALUES ('patients', 'p-1', 0, 'null')").run()`);
      await waitFor(async () => {
        try { return (await probe(container.port)).status === 503; } catch { return false; }
      }, "malformed persisted rows did not fail readiness");
      const liveness = docker(["exec", name, "node", "-e", "fetch('http://127.0.0.1:3000/livez').then(r=>console.log(r.status))"]).trim();
      assert.equal(liveness, "200");
      assert.equal(docker(["exec", name, "sh", "-c", "test -w /app/agent-home/memory && id -un"]).trim(), "node",
        "503 must come from malformed rows, not from storage the app cannot write");
      sqlite(`db.prepare("UPDATE records SET data = ? WHERE collection = 'patients' AND id = 'p-1'").run(${JSON.stringify(JSON.stringify({ id: "p-1", name: "QA Cat", species: "cat", owner: { name: null } }))})`);
      assert.equal((await waitFor(async () => {
        const result = await probe(container.port);
        return result.status === 200 ? result : null;
      }, "readiness did not recover after repairing persisted rows")).status, 200);
      const read = await new Promise((resolve, reject) => {
        const req = request(`http://127.0.0.1:${container.port}/api/patients`, { headers: {
          Host: "127.0.0.1:3000", Origin: "http://127.0.0.1:3000", "X-Requested-With": "vet-agent",
        } }, (response) => { const chunks = []; response.on("data", (chunk) => chunks.push(chunk)); response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() })); });
        req.on("error", reject); req.end();
      });
      assert.equal(read.status, 200);
      assert.match(read.body, /QA Cat/);
    } finally {
      try { docker(["rm", "-f", name]); } catch {}
    }
  });

});
