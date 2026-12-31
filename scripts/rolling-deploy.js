import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { AGENT_HOP_BRIDGE_LOGIN_PREFIX, AGENT_HOP_READER_SESSION, compareAppVersions } from "../lib/storage/migrationCompatibility.js";

const exec = promisify(execFile);
const REPLICAS = ["app1", "app2", "app3"];
const ROUTING = "/etc/nginx/vet/replicas-routing.sh";
const CONTROL = "http://127.0.0.1:8080";
export const LOCK = "/var/lib/vet-routing/roll.lock";
// mkdir is the atomic test-and-set. The holder record lets a refused command name the command
// that holds the lock, and lets release remove only this command's own lock (#277).
export const ACQUIRE = 'if mkdir "$1" 2>/dev/null; then printf "%s\\n" "$2" > "$1/holder" || true; echo acquired; ' +
  'elif [ -d "$1" ]; then echo held; cat "$1/holder" 2>/dev/null || true; else exit 1; fi';
export const RELEASE = 'if [ "$(cat "$1/holder" 2>/dev/null)" = "$2" ]; then rm -f "$1/holder" && rmdir "$1" && echo released; ' +
  'else echo foreign; fi';
export const STALE_STEPS = `follow the runbook's stale-lock steps for ${LOCK}`;
const composeFile = fileURLToPath(new URL("../docker-compose.replicas.yml", import.meta.url));
export const releaseSchemaProbe = `
  import { existsSync } from "node:fs";
  const login = decodeURIComponent(new URL(process.env.DATABASE_URL).username);
  const { AGENT_HOP_READER_SESSION } = await import("./lib/storage/postgresAuthority.js");
  if (login.startsWith(${JSON.stringify(AGENT_HOP_BRIDGE_LOGIN_PREFIX)}) &&
      AGENT_HOP_READER_SESSION !== ${JSON.stringify(AGENT_HOP_READER_SESSION)}) {
    console.log(JSON.stringify({ bridgeLoginRefused: true }));
  } else if (existsSync("./scripts/migration-status.js")) {
    const { migrationStatus } = await import("./scripts/migration-status.js");
    console.log(JSON.stringify(await migrationStatus({ rolling: process.argv[1] === "roll" })));
  } else {
    const { configuredAuthority } = await import("./lib/storage/select.js");
    const authority = configuredAuthority();
    try { await authority.ready(); } finally { await authority.close(); }
    console.log(JSON.stringify({ protocol: 0, pending: [] }));
  }
`;
const runningRelease = `
  import { readFileSync } from "node:fs";
  const storage = await import("./lib/storage/postgresAuthority.js");
  console.log(JSON.stringify({ protocol: storage.MIGRATION_COMPATIBILITY_PROTOCOL ?? 0,
    appVersion: JSON.parse(readFileSync("./package.json", "utf8")).version }));
`;

async function checkReleaseSchema({ compose, active, action }) {
  try {
    const candidate = await compose(["run", "--rm", "--no-deps", "app1", "node", "--input-type=module", "-e", releaseSchemaProbe, action],
      "Probe release schema");
    const { pending, bridgeLoginRefused } = JSON.parse(candidate.stdout.trim().split("\n").at(-1));
    if (bridgeLoginRefused) {
      throw Object.assign(new Error("The PostgreSQL bridge login requires a hop-capable image. Use the bridge image for rollback."),
        { code: "AGENT_HOP_BRIDGE_LOGIN_REFUSED" });
    }
    if (!pending.length) return;
    for (const replica of active) {
      const peer = await compose(["exec", "-T", replica, "node", "--input-type=module", "-e", runningRelease], "Probe running replica release");
      const { protocol, appVersion } = JSON.parse(peer.stdout.trim().split("\n").at(-1));
      if (protocol !== 1 || pending.some(({ minAppVersion }) => compareAppVersions(appVersion, minAppVersion) < 0)) {
        throw new Error("A running replica cannot serve a pending migration");
      }
    }
  } catch (error) {
    if (error.code === "AGENT_HOP_BRIDGE_LOGIN_REFUSED") throw error;
    throw new Error("Check release schema compatibility failed. Use the database cutover procedure in docs/devops/production-runbook.md.");
  }
}

export function describeHolder(text) {
  let holder;
  try {
    holder = JSON.parse(text);
  } catch {
    return text.trim() ? "holder record unreadable" : "holder not recorded";
  }
  const { command, host, pid, since } = holder ?? {};
  if (typeof command !== "string" || !/^(roll|rollback|add|drain|cutover|restore|fix-forward) [A-Za-z0-9_.-]{1,128}$/.test(command) ||
    typeof host !== "string" || !/^[A-Za-z0-9_.-]{1,253}$/.test(host) || !Number.isSafeInteger(pid) || pid <= 0 ||
    typeof since !== "string" || Number.isNaN(Date.parse(since)) || !/^[\dTZ:.+-]{1,40}$/.test(since)) {
    return "holder record unreadable";
  }
  return `${command} on ${host}, pid ${pid}, since ${since}`;
}

export async function rollReplicas(replicas, { ensureSurvivor, detach, stop, start, admit }) {
  for (const replica of replicas) {
    await ensureSurvivor(replica);
    await detach(replica);
    await stop(replica);
    await start(replica);
    await admit(replica);
  }
}

export async function main(argv, { run = exec } = {}) {
  const separator = argv.indexOf("--");
  const [action, value, ...extra] = separator === -1 ? argv : argv.slice(0, separator);
  const composeOptions = separator === -1 ? [] : argv.slice(separator + 1);
  const replacing = action === "roll" || action === "rollback";
  if (extra.length || (replacing ? !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(value ?? "") :
    !["add", "drain"].includes(action) || !REPLICAS.includes(value))) {
    throw new Error("Usage: node scripts/rolling-deploy.js roll TAG | rollback TAG | add REPLICA | drain REPLICA [-- COMPOSE_OPTIONS]");
  }
  const readyMs = Number(process.env.VET_ROLL_READY_MS ?? 60_000);
  if (!Number.isSafeInteger(readyMs) || readyMs < 100 || readyMs > 600_000) {
    throw new Error("VET_ROLL_READY_MS must be an integer between 100 and 600000");
  }
  const env = replacing ? { ...process.env, IMAGE_TAG: value } : process.env;
  const args = ["compose", "-f", composeFile, "--profile", "third", ...composeOptions];

  async function docker(argv, label) {
    try {
      return await run("docker", argv, { env, maxBuffer: 1024 * 1024, timeout: 120_000 });
    } catch {
      throw new Error(`${label} failed`);
    }
  }
  const compose = (command, label) => docker([...args, ...command], label);
  const { stdout: proxyId } = await compose(["ps", "-q", "proxy"], "Find nginx");
  if (!proxyId.trim()) throw new Error("The nginx service must be running");
  const proxy = (command, label) => docker(["exec", proxyId.trim(), ...command], label);
  const pool = async () => {
    const { stdout } = await proxy(["wget", "-qO-", `${CONTROL}/pool`], "Read nginx pool");
    const members = stdout.trim().split(" ");
    if (!members.length || members.some((replica) => !REPLICAS.includes(replica))) {
      throw new Error("nginx returned an invalid replica pool");
    }
    return members;
  };
  const until = async (check, timeout, message) => {
    const deadline = Date.now() + timeout;
    do {
      const result = await check();
      if (result) return result;
      await delay(150);
    } while (Date.now() < deadline);
    throw new Error(message);
  };
  const setPool = async (members) => {
    await proxy(["sh", ROUTING, "reload", ...members], "Reload nginx pool");
    await until(async () => (await pool()).join(" ") === members.join(" "), 5000, "nginx did not activate the requested pool");
  };
  const upstream = async (route) => {
    const result = await proxy([
      "wget", "-T", "3", "-qSO", "/dev/null", "--header", `X-Vet-Session: ${randomUUID()}`, CONTROL + route,
    ], "Check readiness through nginx").catch(() => null);
    return result?.stderr.match(/X-Vet-Upstream:\s*([^\r\n]+)/i)?.[1].trim().split(/,\s*/).at(-1);
  };
  const ready = (replica) => upstream(`/probe/${replica}/readyz`);
  const ensureSurvivor = async (replica) => {
    for (const peer of await pool()) {
      if (peer !== replica && await ready(peer)) return;
    }
    throw new Error(`Cannot drain ${replica} without a ready peer in the nginx pool`);
  };
  const detach = async (replica) => {
    const active = await pool();
    if (active.includes(replica)) await setPool(active.filter((peer) => peer !== replica));
  };
  const stop = async (replica) => {
    const { stdout } = await compose(["ps", "-q", replica], `Find running ${replica}`);
    if (!stdout.trim()) return;
    console.log(`Draining ${replica}`);
    await compose(["stop", replica], `Stop ${replica}`);
    const result = await docker(["inspect", "--format", "{{.State.ExitCode}}", stdout.trim()], `Inspect stopped ${replica}`);
    if (result.stdout.trim() !== "0") throw new Error(`${replica} did not shut down cleanly`);
  };
  const start = async (replica) => {
    console.log(`Starting ${replica}`);
    await compose(["up", "-d", "--no-deps", "--force-recreate", replica], `Start ${replica}`);
  };
  const admit = async (replica) => {
    try {
      const { stdout: id } = await compose(["ps", "-aq", replica], `Find replacement ${replica}`);
      const { stdout: addresses } = await docker([
        "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}", id.trim(),
      ], `Find network address for ${replica}`);
      const endpoints = addresses.trim().split(/\s+/).map((address) => `${address}:3000`);
      const address = await until(async () => {
        const endpoint = await ready(replica);
        return endpoints.includes(endpoint) ? endpoint : null;
      }, readyMs, `${replica} did not become ready through nginx`);
      const active = await pool();
      if (!active.includes(replica)) await setPool(REPLICAS.filter((peer) => peer === replica || active.includes(peer)));
      await until(async () => (await upstream("/routed/readyz")) === address, readyMs,
        `${replica} did not serve readiness from the nginx pool`);
      console.log(`${replica} is ready and serving`);
    } catch (error) {
      await detach(replica);
      await compose(["stop", replica], `Stop unready ${replica}`);
      throw error;
    }
  };

  const record = JSON.stringify({
    command: `${action} ${value}`, host: os.hostname(), pid: process.pid, since: new Date().toISOString(), token: randomUUID(),
  });
  const { stdout: lock } = await proxy(["sh", "-c", ACQUIRE, "rollout-lock", LOCK, record], "Acquire rollout lock");
  const [lockState, ...holder] = lock.trim().split("\n");
  if (lockState !== "acquired") {
    throw new Error(`Another rollout command holds the lock (${describeHolder(holder.join("\n"))}); wait for it to finish, or ${STALE_STEPS}`);
  }
  const release = async () => {
    const { stdout } = await proxy(["sh", "-c", RELEASE, "rollout-lock", LOCK, record], "Release rollout lock");
    if (stdout.trim() !== "released") {
      throw new Error(`The rollout lock now belongs to another command or lost this command's record, so it was left in place; ${STALE_STEPS}`);
    }
  };
  let failure;
  try {
    if (replacing) {
      const active = await pool();
      const targets = active.includes("app3") ? REPLICAS : REPLICAS.slice(0, 2);
      // Restore an unavailable or previously detached replica before disturbing a healthy peer.
      const readiness = await Promise.all(targets.map(async (replica) => ({
        replica, serving: active.includes(replica) && Boolean(await ready(replica)),
      })));
      const ordered = readiness.toSorted((a, b) => Number(a.serving) - Number(b.serving)).map(({ replica }) => replica);
      await ensureSurvivor(ordered[0]);
      await checkReleaseSchema({ compose, active, action });
      if (action === "roll") await compose(["run", "--rm", "--no-deps", "migrate"], "Run release migrations");
      await rollReplicas(ordered, { ensureSurvivor, detach, stop, start, admit });
    } else if (action === "drain") {
      await ensureSurvivor(value);
      await detach(value);
      await stop(value);
    } else if (!(await pool()).includes(value)) {
      await start(value);
      await admit(value);
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await release();
    } catch (error) {
      // Report a release problem without hiding the failure that ended the command.
      if (!failure) throw error;
      console.error(`Could not release the rollout lock (${error.message}); ${STALE_STEPS}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
