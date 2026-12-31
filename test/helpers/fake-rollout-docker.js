#!/usr/bin/env node
// A fake `docker` for scripts/rolling-deploy.js (#277). It models the replica stack's Compose
// services and nginx pool in a state directory and runs every other proxy command (mkdir, rmdir,
// sh, cat) as a real local process, with /var/lib/vet-routing mapped into the state directory.
// Use createFakeDocker(state) as an in-process runner, or run this file as the docker CLI with
// FAKE_DOCKER_STATE set.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execLocal = promisify(execFile);
const REPLICAS = ["app1", "app2", "app3"];
const PROXY_ID = "fake-proxy";

export function initFakeStack(state, { pool = ["app1", "app2"], running = ["app1", "app2"] } = {}) {
  mkdirSync(path.join(state, "running"), { recursive: true });
  mkdirSync(path.join(state, "vet-routing"), { recursive: true });
  writeFileSync(path.join(state, "pool"), pool.join(" "));
  for (const replica of running) writeFileSync(path.join(state, "running", replica), "");
}

export function readFakeStack(state) {
  return {
    pool: readFileSync(path.join(state, "pool"), "utf8").trim().split(" ").filter(Boolean),
    running: REPLICAS.filter((replica) => existsSync(path.join(state, "running", replica))),
    events: existsSync(path.join(state, "events")) ?
      readFileSync(path.join(state, "events"), "utf8").trim().split("\n").filter(Boolean) : [],
  };
}

function failure(message, stderr = "") {
  return Object.assign(new Error(message), { code: 1, stdout: "", stderr });
}

export function createFakeDocker(state, { stopMs = Number(process.env.FAKE_DOCKER_STOP_MS ?? 0), onCall } = {}) {
  const routing = path.join(state, "vet-routing");
  const running = (replica) => existsSync(path.join(state, "running", replica));
  const event = (line) => appendFileSync(path.join(state, "events"), `${line}\n`);
  const address = (replica) => `10.0.0.${REPLICAS.indexOf(replica) + 1}`;
  const pool = () => readFileSync(path.join(state, "pool"), "utf8").trim().split(" ").filter(Boolean);

  async function compose(argv) {
    // compose -f FILE --profile third [COMPOSE_OPTIONS...] COMMAND...
    const command = argv.slice(4);
    const at = command.findIndex((word) => ["ps", "stop", "up", "run"].includes(word));
    const [verb, ...rest] = command.slice(at);
    const service = rest.at(-1);
    if (verb === "ps") {
      if (service === "proxy") return { stdout: `${PROXY_ID}\n`, stderr: "" };
      const all = rest.includes("-aq");
      return { stdout: all || running(service) ? `id-${service}\n` : "", stderr: "" };
    }
    if (verb === "stop") {
      event(`stop-begin ${service}`);
      if (stopMs) await delay(stopMs);
      rmSync(path.join(state, "running", service), { force: true });
      event(`stop-end ${service}`);
      return { stdout: "", stderr: "" };
    }
    if (verb === "up") {
      writeFileSync(path.join(state, "running", service), "");
      writeFileSync(path.join(state, "last-started"), service);
      event(`start ${service}`);
      return { stdout: "", stderr: "" };
    }
    // The release schema probe (#182) prints one JSON line; this fake release has no pending migrations.
    if (verb === "run" && rest.includes("--input-type=module")) return { stdout: '{"protocol":0,"pending":[]}\n', stderr: "" };
    return { stdout: "", stderr: "" };
  }

  async function proxy(command) {
    if (command[0] === "wget" && command.at(-1).endsWith("/pool")) return { stdout: `${pool().join(" ")}\n`, stderr: "" };
    if (command[0] === "wget") {
      const route = new URL(command.at(-1)).pathname;
      const probe = route.match(/^\/probe\/(app[123])\/readyz$/)?.[1];
      const last = existsSync(path.join(state, "last-started")) ? readFileSync(path.join(state, "last-started"), "utf8") : "";
      // nginx's consistent hash is modelled as "prefer the replica admitted most recently".
      const target = probe ?? (pool().includes(last) && running(last) ? last : pool().find(running));
      if (!target || !running(target)) throw failure("wget: server returned error");
      return { stdout: "", stderr: `  HTTP/1.1 200 OK\n  X-Vet-Upstream: ${address(target)}:3000\n` };
    }
    if (command[0] === "sh" && command[1] === "/etc/nginx/vet/replicas-routing.sh") {
      writeFileSync(path.join(state, "pool"), command.slice(3).join(" "));
      event(`pool ${command.slice(3).join(" ")}`);
      return { stdout: "", stderr: "" };
    }
    // Make concurrency tests contend at the atomic lock operation, independent of CI process
    // startup/scheduling order. Each fake Docker process records arrival, then waits for its peers.
    if (command[0] === "sh" && command[1] === "-c" && command[2]?.includes('mkdir "$1"')) {
      const contenders = Number(process.env.FAKE_DOCKER_LOCK_CONTENDERS ?? 0);
      if (contenders > 1) {
        const arrivals = path.join(state, "lock-arrivals");
        mkdirSync(arrivals, { recursive: true });
        writeFileSync(path.join(arrivals, String(process.pid)), "");
        const deadline = Date.now() + 10_000;
        while (readdirSync(arrivals).length < contenders && Date.now() < deadline) await delay(5);
        if (readdirSync(arrivals).length < contenders) throw failure("timed out waiting for lock contenders");
      }
    }
    // Everything else (the rollout lock) runs as a real process against the mapped volume.
    const [file, ...args] = command.map((word) => word.replaceAll("/var/lib/vet-routing", routing));
    try {
      return await execLocal(file, args, { encoding: "utf8" });
    } catch (error) {
      throw failure(error.message, error.stderr);
    }
  }

  return async function docker(file, argv) {
    if (file !== "docker") throw failure(`unexpected executable ${file}`);
    onCall?.(argv);
    if (argv[0] === "compose") return compose(argv);
    if (argv[0] === "exec" && argv[1] === PROXY_ID) return proxy(argv.slice(2));
    if (argv[0] === "inspect") {
      const replica = argv.at(-1).replace(/^id-/, "");
      return { stdout: argv[2].includes("ExitCode") ? "0\n" : `${address(replica)} \n`, stderr: "" };
    }
    throw failure(`unexpected docker ${argv.join(" ")}`);
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const state = process.env.FAKE_DOCKER_STATE;
  if (!state) {
    console.error("FAKE_DOCKER_STATE must be set");
    process.exit(2);
  }
  try {
    const { stdout, stderr } = await createFakeDocker(state)("docker", process.argv.slice(2));
    process.stdout.write(stdout);
    process.stderr.write(stderr);
  } catch (error) {
    process.stderr.write(error.stderr || `${error.message}\n`);
    process.exitCode = 1;
  }
}
