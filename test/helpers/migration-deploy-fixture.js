import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { request } from "node:https";

const root = fileURLToPath(new URL("../../", import.meta.url));
const exec = promisify(execFile);
export const dockerAvailable = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { stdio: "ignore" }).status === 0 &&
  spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

// Uses the HA-05 Compose topology, TLS certificate, authentication seed and traffic scripts.
export async function migrationDeployment(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-migration-deploy-"));
  const project = `vet-migrate-${randomBytes(6).toString("hex")}`;
  const cliEnv = path.join(dir, "compose.vars");
  const appEnv = path.join(dir, "app.vars");
  const cookieFile = path.join(dir, "staff.cookie");
  const fixture = path.join(dir, "correction.json");
  const caFile = path.join(dir, "localhost.pem");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(VET_|DATABASE_URL$|COMPOSE_|IMAGE_|ALLOWED_|OPENROUTER_)/.test(key)));
  const options = { cwd: dir, env, timeout: 240_000 };
  const docker = (args) => exec("docker", args, options);
  const composeOptions = ["--env-file", cliEnv, "-p", project];
  const composeArgs = ["compose", ...composeOptions, "-f", path.join(root, "docker-compose.replicas.yml"), "--profile", "third"];
  const compose = (...args) => docker([...composeArgs, ...args]);
  const command = (script, ...args) => exec(process.execPath, [path.join(root, "scripts", script), ...args, "--", ...composeOptions], options);
  const variants = ["previous"];
  t.after(async () => {
    await compose("down", "-v", "--remove-orphans").catch(() => {});
    await docker(["image", "rm", ...variants.map((tag) => `${project}:${tag}`)]).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(path.join(dir, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-config", path.join(dir, "openssl.cnf"), "-keyout", path.join(dir, "localhost-key.pem"), "-out", caFile], { stdio: "ignore" });
  const password = () => execFileSync("openssl", ["rand", "-hex", "16"], { encoding: "utf8" }).trim();
  const owner = password();
  const app = password();
  const reservation = net.createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  const origin = `https://127.0.0.1:${port}`;
  await writeFile(appEnv, [
    "VET_MODE=production", "VET_CLINIC_ID=synthetic-ha05", "VET_CLINIC_LOCATION=Synthetic Clinic",
    "VET_OIDC_ISSUER=https://identity.invalid", "VET_OIDC_CLIENT_ID=synthetic",
    `VET_OIDC_REDIRECT_URI=${origin}/auth/callback`,
    'VET_STAFF_MEMBERS=[{"sub":"oidc|synthetic-vet","id":"smoke-vet","role":"veterinarian"},{"sub":"oidc|synthetic-admin","id":"smoke-admin","role":"admin"}]',
    `ALLOWED_ORIGINS=${origin}`,
  ].join("\n"), { mode: 0o600 });
  await writeFile(cliEnv, [
    `IMAGE_REPO=${project}`, "IMAGE_TAG=previous", `VET_APP_ENV_FILE=${appEnv}`, `VET_PROXY_CERT_DIR=${dir}`,
    `VET_PROXY_PORT=${port}`, "VET_DRAIN_MS=1500", "VET_PG_SSL=require", `VET_PG_OWNER_PASSWORD=${owner}`, `VET_PG_APP_PASSWORD=${app}`,
    `DATABASE_URL=postgres://vetscribe_app:${app}@postgres/vetscribe`,
    `VET_PG_MIGRATE_URL=postgres://vetscribe:${owner}@postgres/vetscribe`,
  ].join("\n"), { mode: 0o600 });
  await new Promise((resolve) => reservation.close(resolve));
  await docker(["build", "-t", `${project}:previous`, root]);
  const ca = await readFile(caFile);
  const http = (url, requestOptions = {}) => new Promise((resolve, reject) => {
    const outgoing = request(origin + url, { ca, timeout: 5000, ...requestOptions }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
      response.on("error", reject);
    });
    outgoing.on("timeout", () => outgoing.destroy(new Error("Synthetic HTTPS request timed out")));
    outgoing.on("error", reject);
    outgoing.end();
  });
  return {
    dir, compose, command, http, env,
    smokeArgs: [path.join(root, "scripts/deploy-smoke.js"), origin, caFile, cookieFile, fixture],
    async start() {
      await docker([...composeArgs.filter((value, i) => value !== "--profile" && composeArgs[i - 1] !== "--profile"),
        "up", "-d", "--wait", "--wait-timeout", "60"]);
      const seedSource = await readFile(new URL("./ha05-smoke-seed.js", import.meta.url), "utf8");
      const seeded = execFileSync("docker", [...composeArgs, "exec", "-T", "app1", "node", "--input-type=module", "-"],
        { ...options, encoding: "utf8", input: seedSource, stdio: ["pipe", "pipe", "pipe"] });
      const seed = JSON.parse(seeded.trim().split("\n").at(-1));
      await writeFile(cookieFile, seed.cookie, { mode: 0o600 });
      await writeFile(fixture, JSON.stringify(seed.write), { mode: 0o600 });
    },
    async image(tag, filename, sql, appVersion) {
      variants.push(tag);
      const build = `FROM ${project}:previous\nCOPY --chown=node:node ${filename} /app/lib/storage/migrations/pg/${filename}\n` +
        (appVersion ? `RUN node -e 'const fs = require("node:fs"); const f = "./package.json"; const p = require(f); p.version = "${appVersion}"; fs.writeFileSync(f, JSON.stringify(p))'\n` : "");
      await writeFile(path.join(dir, filename), sql);
      await writeFile(path.join(dir, "Dockerfile"), build);
      await docker(["build", "-t", `${project}:${tag}`, dir]);
    },
    async replicas() {
      return Promise.all(["app1", "app2"].map(async (replica) => (await compose("ps", "-q", replica)).stdout.trim()));
    },
  };
}
