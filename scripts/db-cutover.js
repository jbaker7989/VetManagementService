#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { ACQUIRE, LOCK, RELEASE, STALE_STEPS, describeHolder } from "./rolling-deploy.js";

const exec = promisify(execFile);
const REPLICAS = ["app1", "app2", "app3"];
const CONTROL = "http://127.0.0.1:8080";
const ROUTING_STATE = "/var/lib/vet-routing";
const composeFile = fileURLToPath(new URL("../docker-compose.replicas.yml", import.meta.url));
const DEFAULT_DATABASE = { schema: "vetscribe", database: "vetscribe", user: "vetscribe" };

async function checkedExit(child, tool) {
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(`${tool} failed`);
}

export async function saveRestorePoint(file, { run, schema, database, user }) {
  const archive = await open(file, "wx", 0o600);
  let child;
  try {
    child = run("pg_dump", ["--format=custom", "--no-password", "--username", user, "--dbname", database, "--schema", schema]);
    child.stdin.end();
    await Promise.all([
      checkedExit(child, "pg_dump"),
      (async () => {
        for await (const chunk of child.stdout) await archive.writeFile(chunk);
      })(),
    ]);
    await archive.sync();
  } catch {
    child?.kill("SIGKILL");
    await archive.close();
    await rm(file, { force: true });
    throw new Error("PostgreSQL restore point could not be written");
  } finally {
    await archive.close();
  }
}

export async function restoreDatabase(file, { run, schema, database, user }) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Invalid cutover schema");
  const restore = run("pg_restore", ["--exit-on-error", "--file=-"]);
  const psql = run("psql", ["--no-psqlrc", "--quiet", "--no-password", "--set", "ON_ERROR_STOP=1", "--username", user, "--dbname", database]);
  const generated = checkedExit(restore, "pg_restore");
  const applied = checkedExit(psql, "psql");
  psql.stdout.resume();
  async function* transaction() {
    yield `BEGIN;\nDROP SCHEMA IF EXISTS "${schema}" CASCADE;\n`;
    yield* restore.stdout;
    await generated;
    yield "\nCOMMIT;\n";
  }
  try {
    await Promise.all([
      pipeline(createReadStream(file), restore.stdin),
      pipeline(Readable.from(transaction()), psql.stdin),
      generated,
      applied,
    ]);
  } catch {
    restore.kill("SIGKILL");
    psql.kill("SIGKILL");
    await Promise.allSettled([generated, applied]);
    throw new Error("PostgreSQL restore failed");
  }
}

export function rollbackGuidance(before, after) {
  if (!before || !after) return "Migration state unknown. Use restore with the saved point, or fix-forward with a compatible image.";
  const previous = new Map(before.map((entry) => [entry.version, entry.checksum]));
  const changes = after.filter(({ version, checksum }) => previous.get(version) !== checksum);
  if (changes.some(({ contract }) => contract)) {
    return "Contract migration committed. Use restore before starting the previous image, or fix-forward with a compatible image.";
  }
  if (changes.length || before.length !== after.length) {
    return "Migration ledger changed. Use restore before starting the previous image, or fix-forward with a compatible image.";
  }
  return "Migration ledger unchanged. Check that the previous image accepts the ledger, then use fix-forward to restart it.";
}

export async function runCutover({ action, operations, log = console.log }) {
  let step = "Enable maintenance";
  let maintenance = false;
  let restorePoint;
  let before;
  const started = Date.now();
  async function perform(label, work) {
    step = label;
    log(label);
    return work();
  }
  try {
    await perform("Enable maintenance", operations.enableMaintenance);
    maintenance = true;
    await perform("Stop and drain app replicas", operations.stopReplicas);
    if (action === "restore") {
      await perform("Restore PostgreSQL from the selected archive", operations.restore);
    } else {
      before = await perform("Read the current migration ledger", operations.ledger);
      restorePoint = await perform("Write PostgreSQL restore point", operations.restorePoint);
      log(`Restore point saved at ${restorePoint}`);
      await perform("Run release migrations", operations.migrate);
      const after = await perform("Verify the migrated ledger", operations.ledger);
      log(rollbackGuidance(before, after));
    }
    await perform("Start the selected app replicas", operations.startReplicas);
    await perform("Check /readyz on every replica and through nginx", operations.waitReady);
    await perform("Lift maintenance", operations.disableMaintenance);
    log(`Maintenance window: ${Date.now() - started} ms`);
  } catch {
    if (before) log(rollbackGuidance(before, await operations.ledger().catch(() => null)));
    throw new Error(`${step} failed. ${maintenance ? "Maintenance remains active." : "Check maintenance status at the proxy."} ` +
      (restorePoint ? `Keep restore point ${restorePoint}. ` : "") +
      "Check the failed step in the database cutover runbook before restarting replicas.");
  }
}

export async function main(argv, { run = exec } = {}) {
  const separator = argv.indexOf("--");
  const [action, tag, target, ...extra] = separator === -1 ? argv : argv.slice(0, separator);
  const composeOptions = separator === -1 ? [] : argv.slice(separator + 1);
  if (!["cutover", "restore", "fix-forward"].includes(action) || extra.length ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag ?? "") || !target) {
    throw new Error("Usage: node scripts/db-cutover.js cutover TAG BACKUP_DIR | restore TAG RESTORE_FILE | fix-forward TAG BACKUP_DIR [-- COMPOSE_OPTIONS]");
  }
  const readyMs = Number(process.env.VET_CUTOVER_READY_MS ?? 60_000);
  if (!Number.isSafeInteger(readyMs) || readyMs < 100 || readyMs > 600_000) {
    throw new Error("VET_CUTOVER_READY_MS must be an integer between 100 and 600000");
  }
  const location = path.resolve(target);
  const info = await stat(location).catch(() => null);
  if (action === "restore" ? !info?.isFile() : !info?.isDirectory()) {
    throw new Error(action === "restore" ? "Select an existing restore file" : "Select an existing protected backup directory");
  }

  const composeArgs = ["compose", "-f", composeFile, "--profile", "third", ...composeOptions];
  const env = { ...process.env, IMAGE_TAG: tag };
  const dockerOptions = { env, timeout: 120_000 };
  async function docker(args, message) {
    try { return (await run("docker", args, dockerOptions)).stdout.trim(); }
    catch { throw new Error(message); }
  }
  const compose = (args, message) => docker([...composeArgs, ...args], message);
  const proxyId = await compose(["ps", "-q", "proxy"], "Could not find the running nginx service");
  if (!proxyId) throw new Error("Start nginx with the cutover configuration before enabling maintenance");
  const proxy = (args, message = "nginx control failed") => docker(["exec", proxyId, ...args], message);
  const probe = (route) => proxy(["wget", "-T", "3", "-qO-", CONTROL + route]);
  const marker = `${ROUTING_STATE}/maintenance`;
  const backup = {
    ...DEFAULT_DATABASE,
    run: (tool, args) => spawn("docker", [...composeArgs, "exec", "-T", "postgres", tool, ...args], {
      ...dockerOptions, stdio: ["pipe", "pipe", "ignore"],
    }),
  };
  const ledgerSql = `SELECT COALESCE(json_agg(row_to_json(m) ORDER BY version), '[]'::json) FROM (
    SELECT version, checksum, to_jsonb(schema_migrations)->>'contract_release' AS contract
    FROM vetscribe.schema_migrations) AS m`;

  // Share #277's holder-record lock with rolling-deploy.js, so either command names the other.
  const record = JSON.stringify({
    command: `${action} ${tag}`, host: os.hostname(), pid: process.pid, since: new Date().toISOString(), token: randomUUID(),
  });
  const [lockState, ...holder] = (await proxy(["sh", "-c", ACQUIRE, "rollout-lock", LOCK, record],
    "Could not acquire the rollout lock")).split("\n");
  if (lockState !== "acquired") {
    throw new Error(`Another rollout command holds the lock (${describeHolder(holder.join("\n"))}); wait for it to finish, or ${STALE_STEPS}`);
  }
  let failure;
  try {
    const pool = (await probe("/cutover-pool")).split(" ");
    if (!pool.length || new Set(pool).size !== pool.length || pool.some((replica) => !REPLICAS.includes(replica))) {
      throw new Error("Invalid nginx pool. Install the cutover proxy configuration and verify routing");
    }
    async function waitReady(route, label) {
      const deadline = Date.now() + readyMs;
      do {
        if (await probe(route).then(() => true, () => false)) return;
        await delay(200);
      } while (Date.now() < deadline);
      throw new Error(`${label} did not become ready`);
    }
    const operations = {
      async enableMaintenance() {
        await proxy(["touch", marker]);
        if (await probe("/maintenance") !== "on") throw new Error("nginx did not enable maintenance");
      },
      async stopReplicas() {
        const running = await compose(["ps", "-q", ...REPLICAS], "Could not find running replicas");
        await compose(["stop", ...REPLICAS], "Could not stop all old replicas");
        for (const id of running.split(/\s+/).filter(Boolean)) {
          const status = await docker(["inspect", "--format", "{{.State.Running}} {{.State.ExitCode}}", id], "Could not check stopped replica");
          if (status !== "false 0") throw new Error("An old replica did not drain cleanly");
        }
      },
      ledger: async () => JSON.parse(await compose(["exec", "-T", "postgres", "psql", "-XAt", "--no-password",
        "-U", backup.user, "-d", backup.database, "-v", "ON_ERROR_STOP=1", "-c", ledgerSql], "Could not read the migration ledger")),
      async restorePoint() {
        const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
        const file = path.join(location, `vetscribe-${timestamp}.dump`);
        await saveRestorePoint(file, backup);
        return file;
      },
      migrate: () => compose(["run", "--rm", "--no-deps", "migrate"], "Migrator failed"),
      restore: () => restoreDatabase(location, backup),
      startReplicas: () => compose(["up", "-d", "--no-deps", "--force-recreate", ...pool], "Could not start the selected replicas"),
      async waitReady() {
        for (const replica of pool) {
          console.log(`Waiting for ${replica} /readyz`);
          await waitReady(`/probe/${replica}/readyz`, replica);
        }
        await waitReady("/routed/readyz", "nginx upstream");
      },
      disableMaintenance: () => proxy(["rm", "-f", marker]),
    };
    await runCutover({ action, operations });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const released = await proxy(["sh", "-c", RELEASE, "rollout-lock", LOCK, record], "release failed").catch(() => "");
    if (released !== "released") {
      const message = `The rollout lock now belongs to another command, lost this command's record, or could not be released, so it was left in place; ${STALE_STEPS}`;
      // Report a release problem without hiding the failure that ended the cutover.
      if (!failure) throw new Error(message);
      console.error(message);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
