// #136 DB-03 Docker tier: PostgreSQL in both Compose files (profile `postgres`), and a full Compose
// rehearsal: postgres:16 healthy -> one-shot migrate -> app ready on PostgreSQL -> graceful stop.
// The rehearsal needs the #135 adapter and the pg driver; until both are on the branch it is skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { probe } from "../helpers/probe.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const runId = `vet-agent-pg-${process.pid}-${randomBytes(4).toString("hex")}`;
const hasDaemon = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const dependencies = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).dependencies ?? {};
const hasAdapter = existsSync(path.join(root, "lib/storage/postgresAuthority.js")) && Boolean(dependencies.pg);
if (!hasDaemon) console.log("SKIP PostgreSQL Compose tier: docker info failed; no usable Docker daemon is available.");
else if (!hasAdapter) console.log("SKIP PostgreSQL Compose rehearsal: the #135 adapter (lib/storage/postgresAuthority.js and pg) is not on this branch.");

function docker(args, options = {}) {
  return execFileSync("docker", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 20 * 1024 * 1024, ...options });
}

// Rendered in an isolated directory with an empty .env, so a developer's own .env never leaks in.
async function renderConfig(t, file, env = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-pg-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, file), await readFile(path.join(root, file), "utf8"));
  await writeFile(path.join(dir, ".env"), "");
  const result = spawnSync("docker", ["compose", "-f", file, "config", "--format", "json"], {
    cwd: dir, encoding: "utf8",
    env: { ...cleanEnv(), IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-abc1234", ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|DATABASE_URL$|COMPOSE_|IMAGE_)/.test(key)));

for (const file of ["docker-compose.yml", "docker-compose.deploy.yml"]) {
  test(`AC6: ${file} stays on SQLite without the postgres profile`, { skip: !hasDaemon }, async (t) => {
    const config = await renderConfig(t, file);
    assert.deepEqual(Object.keys(config.services), ["app"]);
    assert.equal(config.services.app.environment.VET_STORAGE, "sqlite");
    assert.equal(config.services.app.depends_on.migrate.required, false, "the migrate dependency is optional when the profile is off");
    assert.ok(!Object.keys(config.volumes).some((name) => /pg|postgres/.test(name)));
  });

  test(`AC6: ${file} postgres profile adds postgres:16 with a named volume and healthcheck, and migrate runs first`, { skip: !hasDaemon }, async (t) => {
    const config = await renderConfig(t, file, { COMPOSE_PROFILES: "postgres", VET_STORAGE: "postgres" });
    const { postgres, migrate, app } = config.services;
    assert.equal(postgres.image, "postgres:16");
    const data = postgres.volumes.find((volume) => volume.target === "/var/lib/postgresql/data");
    assert.equal(data.type, "volume");
    assert.ok(config.volumes[data.source], "the data directory is a named volume");
    assert.match(postgres.healthcheck.test.join(" "), /pg_isready/);
    assert.ok(postgres.volumes.some((volume) => volume.target.startsWith("/docker-entrypoint-initdb.d/") && volume.read_only));
    assert.equal(postgres.ports, undefined, "the database is never published on the host");
    assert.equal(postgres.environment.POSTGRES_PASSWORD, "", "no password is committed; the operator supplies it");
    assert.deepEqual(migrate.command, ["node", "scripts/db-migrate.js"]);
    assert.equal(migrate.restart, "no");
    assert.equal(migrate.environment.VET_STORAGE, "postgres");
    assert.equal(migrate.depends_on.postgres.condition, "service_healthy");
    assert.equal(app.depends_on.migrate.condition, "service_completed_successfully");
    assert.equal(app.environment.VET_STORAGE, "postgres");
    if (file === "docker-compose.deploy.yml") assert.equal(migrate.image, app.image, "migrations run from the deployed image");
    const raw = await readFile(path.join(root, file), "utf8");
    assert.doesNotMatch(raw, /POSTGRES_PASSWORD:\s*["']?[^$\s"']/, "no literal database password");
  });
}

test("AC6/AC4/AC7: Compose rehearsal on PostgreSQL: migrate, ready, idempotent restart, graceful stop", { skip: !hasDaemon || !hasAdapter, timeout: 600000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-pg-compose-"));
  const image = `${runId}:app`;
  const project = runId;
  // Throwaway credentials for this run only; never written to the repository.
  const ownerPassword = randomBytes(18).toString("hex");
  const appPassword = randomBytes(18).toString("hex");
  const env = {
    ...cleanEnv(), COMPOSE_PROFILES: "postgres", VET_STORAGE: "postgres", VET_PG_SSL: "require",
    VET_PG_OWNER_PASSWORD: ownerPassword, VET_PG_APP_PASSWORD: appPassword,
    DATABASE_URL: `postgres://vetscribe_app:${appPassword}@postgres:5432/vetscribe`,
    VET_PG_MIGRATE_URL: `postgres://vetscribe:${ownerPassword}@postgres:5432/vetscribe`,
  };
  const files = ["-f", "docker-compose.yml", "-f", "override.yml"];
  const compose = (args) => docker(["compose", "-p", project, ...files, ...args], { cwd: dir, env });
  let started = false;
  t.after(async () => {
    if (started) { try { compose(["down", "-v", "--remove-orphans"]); } catch {} }
    try { docker(["image", "rm", "-f", image]); } catch {}
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(path.join(dir, "docker-compose.yml"), await readFile(path.join(root, "docker-compose.yml"), "utf8"));
  await cp(path.join(root, "deploy"), path.join(dir, "deploy"), { recursive: true });
  await writeFile(path.join(dir, ".env"), "");
  await writeFile(path.join(dir, "override.yml"), [
    "services:",
    "  app:",
    `    image: ${image}`,
    "    build: !reset null",
    "    ports: !override",
    "      - \"127.0.0.1:0:3000\"",
    `    labels: { vet-agent-test: ${runId} }`,
    "  migrate:",
    `    image: ${image}`,
    "    build: !reset null",
    "",
  ].join("\n"));
  docker(["build", "--label", `vet-agent-test=${runId}`, "-t", image, "."]);

  started = true;
  compose(["up", "-d", "--wait"]);
  const migrateExit = () => JSON.parse(docker(["inspect", compose(["ps", "-aq", "migrate"]).trim()]))[0].State;
  assert.deepEqual([migrateExit().Status, migrateExit().ExitCode], ["exited", 0]);
  const appId = compose(["ps", "-q", "app"]).trim();
  // Port 0 publishes a new host port each time the container starts, so it is read on every probe.
  const hostPort = () => JSON.parse(docker(["inspect", "--format", "{{json .NetworkSettings.Ports}}", appId]))["3000/tcp"][0].HostPort;
  const ready = async () => {
    const response = await probe(hostPort());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.database.status, "ok");
    assert.ok(["string", "number"].includes(typeof body.database.migrationVersion), "the applied migration version is reported");
    return body;
  };
  const first = await ready();
  assert.doesNotMatch(JSON.stringify(first), new RegExp(`${appPassword}|${ownerPassword}|postgres:5432`));

  // Restart the app (migrate runs again, idempotently) with the database volume kept.
  compose(["stop", "app"]);
  const stopped = JSON.parse(docker(["inspect", appId]))[0].State;
  assert.equal(stopped.ExitCode, 0, "graceful shutdown on PostgreSQL");
  const appLogs = spawnSync("docker", ["logs", appId], { encoding: "utf8" });
  const logs = appLogs.stdout + appLogs.stderr + compose(["logs", "migrate"]);
  assert.match(logs, /shutdown: complete/);
  assert.doesNotMatch(logs, new RegExp(`${appPassword}|${ownerPassword}`), "no credentials in container logs");
  compose(["up", "-d", "--wait"]);
  assert.deepEqual([migrateExit().Status, migrateExit().ExitCode], ["exited", 0]);
  assert.equal((await ready()).database.migrationVersion, first.database.migrationVersion);
});
