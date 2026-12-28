import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));
const available = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { stdio: "ignore" }).status === 0 &&
  spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

test("HA-05 AC1–AC3: the Compose runbook rolls, scales and rolls back under verified TLS traffic", {
  skip: !available, timeout: 420_000,
}, async (t) => {
  const composeFile = path.join(root, "docker-compose.replicas.yml");
  await readFile(composeFile);
  await readFile(path.join(root, "scripts/rolling-deploy.js"));
  await readFile(path.join(root, "scripts/deploy-smoke.js"));

  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-ha05-compose-"));
  const project = `vet-ha05-${randomBytes(6).toString("hex")}`;
  const appEnv = path.join(dir, "app.vars");
  const cliEnv = path.join(dir, "compose.vars");
  const cookieFile = path.join(dir, "staff.cookie");
  const fixture = path.join(dir, "correction.json");
  const ca = path.join(dir, "localhost.pem");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(VET_|DATABASE_URL$|COMPOSE_|IMAGE_|ALLOWED_|OPENROUTER_)/.test(key)));
  const dockerOptions = { cwd: dir, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"] };
  const docker = (args, options) => execFileSync("docker", args, { ...dockerOptions, ...options });
  const dockerAsync = (args) => promisify(execFile)("docker", args, { cwd: dir, env, timeout: 130_000 });
  const composeArgs = ["compose", "--env-file", cliEnv, "-p", project, "-f", composeFile];
  const compose = (...args) => docker([...composeArgs, ...args]).trim();
  const deploy = (args, extra = {}) => promisify(execFile)(process.execPath, [
    path.join(root, "scripts", "rolling-deploy.js"), ...args, "--", "--env-file", cliEnv, "-p", project,
  ], { cwd: dir, env: { ...env, ...extra }, timeout: 180_000 });
  let smoke;
  let smokeExit;
  t.after(async () => {
    if (smoke && smoke.exitCode === null && smoke.signalCode === null) {
      smoke.kill("SIGTERM");
      await smokeExit;
    }
    await dockerAsync([...composeArgs, "--profile", "third", "down", "-v", "--remove-orphans"]).catch(() => {});
    await dockerAsync(["image", "rm", `${project}:previous`, `${project}:next`, `${project}:unready`, `${project}:schema-drift`]).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(path.join(dir, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-config", path.join(dir, "openssl.cnf"), "-keyout", path.join(dir, "localhost-key.pem"), "-out", ca], { stdio: "ignore" });
  const ownerPassword = randomBytes(16).toString("hex");
  const appPassword = randomBytes(16).toString("hex");
  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const origin = `https://127.0.0.1:${reservation.address().port}`;
  await writeFile(appEnv, [
    "VET_MODE=production", "VET_CLINIC_ID=synthetic-ha05", "VET_CLINIC_LOCATION=Synthetic Clinic",
    "VET_OIDC_ISSUER=https://identity.invalid",
    "VET_OIDC_CLIENT_ID=synthetic", `VET_OIDC_REDIRECT_URI=${origin}/auth/callback`,
    'VET_STAFF_MEMBERS=[{"sub":"oidc|synthetic-vet","id":"smoke-vet","role":"veterinarian"},{"sub":"oidc|synthetic-admin","id":"smoke-admin","role":"admin"}]',
    `ALLOWED_ORIGINS=${origin}`,
  ].join("\n") + "\n", { mode: 0o600 });
  await writeFile(cliEnv, [
    `IMAGE_REPO=${project}`, "IMAGE_TAG=previous", `VET_APP_ENV_FILE=${appEnv}`,
    `VET_PROXY_CERT_DIR=${dir}`, `VET_PROXY_PORT=${reservation.address().port}`, "VET_DRAIN_MS=1500", "VET_PG_SSL=require",
    `VET_PG_OWNER_PASSWORD=${ownerPassword}`, `VET_PG_APP_PASSWORD=${appPassword}`,
    `DATABASE_URL=postgres://vetscribe_app:${appPassword}@postgres/vetscribe`,
    `VET_PG_MIGRATE_URL=postgres://vetscribe:${ownerPassword}@postgres/vetscribe`,
  ].join("\n") + "\n", { mode: 0o600 });
  await new Promise((resolve) => reservation.close(resolve));

  const model = JSON.parse(compose("config", "--format", "json"));
  assert.equal(model.services.postgres.image, "postgres:16");
  for (const replica of ["app1", "app2"]) {
    assert.equal(model.services[replica].environment.VET_STORAGE, "postgres");
    assert.ok(!model.services[replica].ports?.length);
    assert.equal(model.services[replica].depends_on.migrate.condition, "service_completed_successfully");
  }
  assert.ok(!model.services.postgres.ports?.length);
  assert.deepEqual(model.services.proxy.ports.map(({ target }) => target), [8443]);
  await dockerAsync(["build", "-t", `${project}:previous`, root]);
  docker(["build", "-t", `${project}:next`, "-"], {
    input: `FROM ${project}:previous\nLABEL vet.test-release=next\n`,
    stdio: ["pipe", "pipe", "pipe"],
  });
  docker(["build", "-t", `${project}:unready`, "-"], {
    input: `FROM ${project}:previous\nCMD ["node","-e","setInterval(() => {}, 1000)"]\n`,
    stdio: ["pipe", "pipe", "pipe"],
  });
  docker(["build", "-t", `${project}:schema-drift`, "-"], {
    input: `FROM ${project}:previous\nRUN printf 'SELECT 1;\\n' > ./lib/storage/migrations/pg/999-deploy-test.sql\n`,
    stdio: ["pipe", "pipe", "pipe"],
  });
  await dockerAsync([...composeArgs, "up", "-d", "--wait", "--wait-timeout", "60"]);

  const id = (replica) => compose("ps", "-aq", replica);
  const ids = () => [id("app1"), id("app2")];
  const seedSource = await readFile(path.join(root, "test/helpers/ha05-smoke-seed.js"), "utf8");
  const seed = JSON.parse(docker([...composeArgs, "exec", "-T", "app1", "node", "--input-type=module", "-"],
    { input: seedSource, stdio: ["pipe", "pipe", "pipe"] }).trim().split("\n").at(-1));
  await writeFile(cookieFile, seed.cookie, { mode: 0o600 });
  await writeFile(fixture, JSON.stringify(seed.write), { mode: 0o600 });
  const events = [];
  let pending = "";
  smoke = spawn(process.execPath, [path.join(root, "scripts/deploy-smoke.js"), origin, ca, cookieFile, fixture], {
    cwd: dir, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let errors = "";
  smokeExit = once(smoke, "exit");
  smoke.stdout.setEncoding("utf8");
  smoke.stdout.on("data", (chunk) => {
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop();
    for (const line of lines) events.push(JSON.parse(line));
  });
  smoke.stderr.on("data", (chunk) => { errors += chunk; });
  const until = async (predicate) => {
    for (let i = 0; i < 150; i++) {
      if (await predicate()) return;
      await delay(100);
    }
    assert.fail("timed out waiting for traffic");
  };
  await until(() => events.some((event) => event.operation === "write" && event.status === 200));
  async function assertBothServe(replicas) {
    const output = await dockerAsync([...composeArgs, "exec", "-T", "proxy", "sh", "-c",
      'for i in $(seq 1 24); do wget -qSO /dev/null "http://127.0.0.1:8080/routed/readyz" 2>&1; done']);
    const routed = [...output.stdout.matchAll(/X-Vet-Upstream:\s*([^\s,]+)/gi)].map((match) => match[1]);
    for (const replica of replicas) {
      const address = docker(["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", id(replica)]).trim();
      assert.ok(routed.includes(`${address}:3000`), `${replica} must serve the nginx pool`);
    }
  }
  await assertBothServe(["app1", "app2"]);
  const oldIds = ids();
  const oldImage = docker(["inspect", "--format", "{{.Image}}", oldIds[0]]).trim();
  // Subscribe before rolling. Docker only retains a bounded history, shared by all daemon clients.
  const lifecycle = [];
  let migrationsStarted = 0;
  const watcher = spawn("docker", ["events", "--since", new Date(Date.now() - 1_000).toISOString(),
    "--filter", `label=com.docker.compose.project=${project}`, "--filter", "event=die", "--filter", "event=start",
    "--format", "{{json .}}"], { cwd: dir, env, stdio: ["ignore", "pipe", "ignore"] });
  const watcherExit = once(watcher, "close");
  t.after(async () => {
    watcher.kill();
    await watcherExit;
  });
  createInterface({ input: watcher.stdout }).on("line", (line) => {
    const { Action, Actor } = JSON.parse(line);
    if (Action === "start" && Actor.Attributes["com.docker.compose.service"] === "migrate") migrationsStarted++;
    lifecycle.push({ action: Action, id: Actor.ID, exitCode: Actor.Attributes.exitCode });
  });
  await assert.rejects(deploy(["roll", "schema-drift"]), /check release schema compatibility/i);
  assert.deepEqual(ids(), oldIds, "a changed migration manifest leaves both originals serving");
  assert.equal(migrationsStarted, 0, "schema preflight does not apply the new migration");
  const startIndex = events.length;
  await deploy(["roll", "next"]);
  const newIds = ids();
  for (let i = 0; i < oldIds.length; i++) assert.notEqual(newIds[i], oldIds[i]);
  for (const container of newIds) {
    assert.equal(docker(["inspect", "--format", "{{.Config.Image}}", container]).trim(), `${project}:next`);
    assert.notEqual(docker(["inspect", "--format", "{{.Image}}", container]).trim(), oldImage);
  }
  await assertBothServe(["app1", "app2"]);
  await until(() => lifecycle.some(({ action, id }) => action === "start" && id === newIds[1]));
  assert.deepEqual(lifecycle.filter(({ action, id }) => newIds.includes(id) || (action === "die" && oldIds.includes(id))), [
    { action: "die", id: oldIds[0], exitCode: "0" },
    { action: "start", id: newIds[0], exitCode: undefined },
    { action: "die", id: oldIds[1], exitCode: "0" },
    { action: "start", id: newIds[1], exitCode: undefined },
  ]);
  assert.ok(events.slice(startIndex).some(({ operation }) => operation === "write"), "writes ran during the rollout");

  env.IMAGE_TAG = "next";
  await deploy(["add", "app3"]);
  await assertBothServe(["app1", "app2", "app3"]);
  assert.equal(docker(["inspect", "--format", "{{.Config.Image}}", id("app3")]).trim(), `${project}:next`);
  await deploy(["drain", "app3"]);
  assert.equal(compose("ps", "-q", "app3"), "");

  const sibling = id("app2");
  await assert.rejects(deploy(["roll", "unready"], { VET_ROLL_READY_MS: "2500" }), /app1.*ready/i);
  assert.equal(id("app2"), sibling, "failed readiness must leave the next replica in place");
  const migrationsBeforeRollback = migrationsStarted;
  assert.ok(migrationsBeforeRollback >= 2, "each forward rollout ran its migration job");
  await deploy(["rollback", "previous"]);
  assert.equal(migrationsStarted, migrationsBeforeRollback, "rollback preserves the existing migrations and grants");
  for (const container of ids()) assert.equal(docker(["inspect", "--format", "{{.Config.Image}}", container]).trim(), `${project}:previous`);
  await assertBothServe(["app1", "app2"]);
  smoke.kill("SIGTERM");
  assert.deepEqual(await smokeExit, [0, null], errors);
  assert.ok(events.filter(({ operation, status }) => operation === "patients" && status === 200).length > 4);
  assert.equal(events.filter(({ operation, replayed }) => operation === "write" && replayed === false).length, 1);
  assert.ok(events.some(({ operation, replayed }) => operation === "write" && replayed === true));
  assert.deepEqual(events.filter(({ ok }) => !ok), []);
  t.diagnostic(`${events.length} verified TLS requests, zero failures, both original containers exited cleanly`);
});
