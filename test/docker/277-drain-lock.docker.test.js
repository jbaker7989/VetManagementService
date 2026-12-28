// #277 end-to-end: two `drain` commands at once against the real replica Compose stack (nginx
// proxy, routing volume, PostgreSQL and two app replicas). The app image is a minimal synthetic
// stand-in that serves /readyz and exits cleanly, so the test exercises the deploy path only.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));
const available = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { stdio: "ignore" }).status === 0 &&
  spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;
const run = promisify(execFile);

const stubServer = `
const http = require("node:http");
const server = http.createServer((req, res) => {
  res.writeHead(req.url === "/readyz" ? 200 : 404, { "content-type": "text/plain" });
  res.end(req.url === "/readyz" ? "ready" : "missing");
});
server.listen(3000, "0.0.0.0");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

test("#277 AC1/AC2 e2e: two drains at once on the replica stack, exactly one drains and a ready replica keeps serving", {
  skip: !available, timeout: 300_000,
}, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-277-e2e-"));
  const project = `vet-277-${randomBytes(6).toString("hex")}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(VET_|DATABASE_URL$|COMPOSE_|IMAGE_|ALLOWED_|OPENROUTER_)/.test(key)));
  const cliEnv = path.join(dir, "compose.vars");
  const composeArgs = ["compose", "--env-file", cliEnv, "-p", project, "-f", path.join(root, "docker-compose.replicas.yml")];
  const docker = async (args) => (await run("docker", args, { cwd: dir, env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
  const proxy = (...command) => docker([...composeArgs, "exec", "-T", "proxy", ...command]);
  const drain = (replica) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(root, "scripts/rolling-deploy.js"), "drain", replica, "--", "--env-file", cliEnv, "-p", project],
      { cwd: dir, env, timeout: 180_000 }, (error, stdout, stderr) =>
        resolve({ replica, code: error ? error.code : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
  t.after(async () => {
    await docker([...composeArgs, "--profile", "third", "down", "-v", "--remove-orphans"]).catch(() => {});
    await docker(["image", "rm", `${project}:stub`]).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  const image = path.join(dir, "image");
  await mkdir(path.join(image, "scripts"), { recursive: true });
  await writeFile(path.join(image, "server.js"), stubServer);
  await writeFile(path.join(image, "scripts", "db-migrate.js"), "console.log('synthetic migration');\n");
  await writeFile(path.join(image, "Dockerfile"),
    'FROM node:24-bookworm\nWORKDIR /app\nCOPY server.js ./\nCOPY scripts ./scripts\nCMD ["node", "server.js"]\n');
  await docker(["build", "-q", "-t", `${project}:stub`, image]);

  await writeFile(path.join(dir, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n");
  await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-config", path.join(dir, "openssl.cnf"), "-keyout", path.join(dir, "localhost-key.pem"), "-out", path.join(dir, "localhost.pem")]);
  const ownerPassword = randomBytes(16).toString("hex");
  const appPassword = randomBytes(16).toString("hex");
  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  await writeFile(path.join(dir, "app.vars"), "VET_CLINIC_ID=synthetic-277\n", { mode: 0o600 });
  await writeFile(cliEnv, [
    `IMAGE_REPO=${project}`, "IMAGE_TAG=stub", `VET_APP_ENV_FILE=${path.join(dir, "app.vars")}`,
    `VET_PROXY_CERT_DIR=${dir}`, `VET_PROXY_PORT=${port}`, "VET_PG_SSL=require",
    `VET_PG_OWNER_PASSWORD=${ownerPassword}`, `VET_PG_APP_PASSWORD=${appPassword}`,
    `DATABASE_URL=postgres://vetscribe_app:${appPassword}@postgres/vetscribe`,
    `VET_PG_MIGRATE_URL=postgres://vetscribe:${ownerPassword}@postgres/vetscribe`,
  ].join("\n") + "\n", { mode: 0o600 });
  await docker([...composeArgs, "up", "-d", "--wait", "--wait-timeout", "90"]);
  assert.equal(await proxy("wget", "-qO-", "http://127.0.0.1:8080/pool"), "app1 app2");

  const results = await Promise.all([drain("app1"), drain("app2")]);
  const won = results.filter(({ code }) => code === 0);
  const lost = results.filter(({ code }) => code !== 0);
  assert.equal(won.length, 1, JSON.stringify(results));
  assert.equal(lost.length, 1, JSON.stringify(results));
  assert.equal(won[0].stdout, `Draining ${won[0].replica}`);
  assert.match(lost[0].stderr,
    /^Another rollout command holds the lock \(drain app[12] on .+, pid \d+, since [\d-]+T[\d:.]+Z\); wait for it to finish, or follow the runbook's stale-lock steps for \/var\/lib\/vet-routing\/roll\.lock$/);
  assert.ok(lost[0].stderr.includes(`(drain ${won[0].replica} on `), lost[0].stderr);

  const survivor = lost[0].replica;
  assert.equal(await proxy("wget", "-qO-", "http://127.0.0.1:8080/pool"), survivor);
  assert.equal(await docker([...composeArgs, "ps", "-q", won[0].replica]), "", `${won[0].replica} was stopped`);
  assert.notEqual(await docker([...composeArgs, "ps", "-q", survivor]), "", `${survivor} still runs`);
  const routed = await proxy("sh", "-c", "wget -qSO /dev/null http://127.0.0.1:8080/routed/readyz 2>&1");
  const survivorAddress = await docker(["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
    await docker([...composeArgs, "ps", "-q", survivor])]);
  assert.match(routed, new RegExp(`X-Vet-Upstream:\\s*${survivorAddress.replaceAll(".", "\\.")}:3000`), routed);
  await assert.rejects(proxy("test", "-e", "/var/lib/vet-routing/roll.lock"), "the winner released the lock");
});
