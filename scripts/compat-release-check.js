// CI exercises the previous app and contract suite against candidate DDL on disposable PostgreSQL 16.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, realpath } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { withCompatPool } from "./compat-release-pool.js";
import { BOOTSTRAP_MIGRATION, loadMigrations } from "../lib/storage/migrationCompatibility.js";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";

const [worktree, candidateMigrations, scratch] = process.argv.slice(2);
const [previous, migrationsDir] = await Promise.all([realpath(worktree), realpath(candidateMigrations)]);
const testUrl = process.env.VET_PG_TEST_URL;
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(VET_|PORT$|HOST$|DATABASE_URL$|OIDC|BACKUP_|AGENT_|OPENROUTER_|SHUTDOWN_|ALLOW_PUBLIC_BIND$)/.test(name)));
const hook = fileURLToPath(new URL("./compat-release-hook.js", import.meta.url));

async function httpSmoke(env) {
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const child = spawn(process.execPath, ["--import", hook, path.join(previous, "server.js")], {
    cwd: scratch, env: { ...env, PORT: String(port), HOST: "127.0.0.1" }, stdio: "ignore",
  });
  const exited = once(child, "close");
  try {
    const deadline = Date.now() + 15_000;
    while (child.exitCode === null && Date.now() < deadline) {
      const response = await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (response) {
        const body = await response.json();
        if (response.ok && body.database?.status === "ok") {
          console.log("previous PostgreSQL HTTP readiness passed");
          return;
        }
      }
      await delay(100);
    }
    throw new Error("Previous PostgreSQL HTTP readiness failed");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

async function exercisePrevious() {
  const suffix = randomUUID().replaceAll("-", "");
  const database = `compat_${suffix}`;
  const appRole = `app_${suffix}`;
  const admin = withCompatPool(pg, { connectionString: testUrl, max: 1 });
  const candidateUrl = new URL(testUrl);
  candidateUrl.pathname = "/" + database;
  const owner = withCompatPool(pg, { connectionString: candidateUrl.href });
  const appUrl = new URL(candidateUrl);
  appUrl.searchParams.set("options", `-c role=${appRole}`);
  const adapter = await import(pathToFileURL(path.join(previous, "lib/storage/postgresAuthority.js")));
  const prevMigrations = await loadMigrations(path.join(previous, "lib/storage/migrations/pg"));
  const nextMigrations = await loadMigrations(migrationsDir);
  const pending = nextMigrations.slice(prevMigrations.length);
  const env = {
    ...cleanEnv, VET_COMPAT_WORKTREE: previous, VET_COMPAT_MIGRATIONS_DIR: migrationsDir, VET_PG_TEST_URL: candidateUrl.href,
    VET_MODE: "development", VET_STORAGE: "postgres", DATABASE_URL: appUrl.href, VET_DATA_DIR: path.join(scratch, "data"),
  };
  try {
    await mkdir(env.VET_DATA_DIR, { mode: 0o700 });
    await admin.query(`CREATE DATABASE ${database}`);
    await admin.query(`CREATE ROLE ${appRole} NOLOGIN`);
    await owner.query("CREATE SCHEMA vetscribe");
    await adapter.migratePostgres({ pool: owner, appRole });
    await migratePostgres({ pool: owner, appRole, migrationsDir });
    const pool = withCompatPool(pg, { connectionString: appUrl.href });
    const authority = adapter.createPostgresAuthority({ pool });
    try {
      await authority.ready();
    } catch (error) {
      if (adapter.MIGRATION_COMPATIBILITY_PROTOCOL !== undefined || pending.length !== 1 ||
          !BOOTSTRAP_MIGRATION.test(pending[0].version) ||
          error.code !== "STORAGE_UNAVAILABLE" || error.cause?.message !== "PostgreSQL migration checksum mismatch") throw error;
      env.VET_COMPAT_BOOTSTRAP_CHECKSUM = pending[0].checksum;
      console.log("legacy bootstrap readiness exception exercised");
    } finally {
      await authority.close();
    }
    await httpSmoke(env);
    const suite = spawn(process.execPath, ["--import", hook, "--test", "--test-timeout=45000",
      "test/storage-contract.test.js", "test/postgres-authority.test.js", "test/storage-postgres-e2e.test.js"], {
      cwd: previous, env, stdio: "inherit", timeout: 120_000,
    });
    if ((await once(suite, "close"))[0] !== 0) throw new Error("Previous release storage tests failed");
  } finally {
    await owner.end();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${appRole}`);
    } finally {
      await admin.end();
    }
  }
}

try {
  if (!testUrl) throw new Error("VET_PG_TEST_URL is required");
  await exercisePrevious();
} catch (error) {
  const reason = error.code === "SCHEMA_APP_VERSION_UNSUPPORTED" ? error.code :
    /^(?:VET_PG_TEST_URL is required|Previous (?:PostgreSQL HTTP readiness|release storage tests) failed)$/.test(error.message) ? error.message :
      "Previous PostgreSQL migration or readiness check failed";
  console.error(reason);
  process.exitCode = 1;
}
