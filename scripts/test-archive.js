#!/usr/bin/env node
// #18 self-contained archive test runner: builds the pinned local Object Lock provider fixture, starts it
// with random SYNTHETIC credentials, creates separate writer/verifier/hold/disposition identities, runs the
// real provider integration and CLI E2E tests, then removes the container and its anonymous volumes.
// If Docker or the provider is unavailable it exits non-zero with a BLOCKER message: there is no skip path.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMAGE = "vetscribe-archive-fixture:test";
const NAME = `vetscribe-archive-fixture-${crypto.randomBytes(4).toString("hex")}`;
const ROLES = ["writer", "verifier", "hold", "disposer"];

function run(cmd, args, { allowFail = false } = {}) {
  const result = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0 && !allowFail) {
    // Never echo credentials: only the command name and a trimmed provider message.
    throw new Error(`${cmd} ${args[0]} failed: ${(result.stderr || result.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
  }
  return result;
}

const secret = () => crypto.randomBytes(18).toString("base64url");
const access = (role) => `${role}${crypto.randomBytes(6).toString("hex")}`.toUpperCase();

async function waitHealthy(endpoint) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("provider fixture did not become healthy within 30 s");
}

let started = false;
let everStarted = false;
function cleanup() {
  if (started) run("docker", ["rm", "-f", "-v", NAME], { allowFail: true });
  started = false;
}
process.on("SIGINT", () => { cleanup(); process.exit(130); });
process.on("SIGTERM", () => { cleanup(); process.exit(143); });

let exitCode = 1;
try {
  const docker = run("docker", ["version", "--format", "{{.Server.Version}}"], { allowFail: true });
  if (docker.status !== 0) throw new Error("Docker daemon unavailable");
  console.log(`[archive-fixture] docker server ${docker.stdout.trim()}; node ${process.version}`);
  run("docker", ["build", "-q", "-t", IMAGE, "test/archive/fixture"]);
  const rootAccess = access("root");
  const rootSecret = secret();
  run("docker", ["run", "-d", "--name", NAME, "--label", "org.vetscribe.archive-fixture=1", "-p", "127.0.0.1::7070",
    "-e", `ROOT_ACCESS_KEY=${rootAccess}`, "-e", `ROOT_SECRET_KEY=${rootSecret}`, IMAGE]);
  started = true;
  everStarted = true;
  const port = run("docker", ["port", NAME, "7070/tcp"]).stdout.trim().split("\n")[0].split(":").at(-1);
  const endpoint = `http://127.0.0.1:${port}`;
  await waitHealthy(endpoint);
  const version = run("docker", ["exec", NAME, "versitygw", "--version"]).stdout.trim().split("\n")[0];
  console.log(`[archive-fixture] ${version} at ${endpoint} (container ${NAME})`);

  const env = { ...process.env, ARCHIVE_FIXTURE_ENDPOINT: endpoint, ARCHIVE_FIXTURE_CONTAINER: NAME,
    ARCHIVE_FIXTURE_ROOT_ACCESS_KEY: rootAccess, ARCHIVE_FIXTURE_ROOT_SECRET_KEY: rootSecret };
  for (const role of ROLES) {
    const key = access(role);
    const value = secret();
    run("docker", ["exec", NAME, "versitygw", "admin", "--access", rootAccess, "--secret", rootSecret, "--endpoint-url", "http://127.0.0.1:7080",
      "create-user", "--access", key, "--secret", value, "--role", "user"]);
    env[`ARCHIVE_FIXTURE_${role.toUpperCase()}_ACCESS_KEY`] = key;
    env[`ARCHIVE_FIXTURE_${role.toUpperCase()}_SECRET_KEY`] = value;
  }
  console.log(`[archive-fixture] identities created: root(admin, fixture/attacker only), ${ROLES.join(", ")}`);

  const files = readdirSync(path.join(ROOT, "test", "archive")).filter((name) => name.endsWith(".archive.test.js")).sort()
    .map((name) => path.join("test", "archive", name));
  const child = spawn(process.execPath, ["--test", "--test-concurrency=1", "--test-timeout=300000", ...process.argv.slice(2), ...files],
    { cwd: ROOT, env, stdio: "inherit" });
  exitCode = await new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
} catch (error) {
  console.error(`[archive-fixture] BLOCKER: ${error.message}. Real provider tests were NOT run and are NOT skipped.`);
  exitCode = 1;
} finally {
  cleanup();
  if (everStarted) {
    const leftovers = run("docker", ["ps", "-a", "-q", "--filter", `name=${NAME}`], { allowFail: true }).stdout?.trim();
    console.log(`[archive-fixture] cleanup: container ${NAME} ${leftovers ? "STILL PRESENT" : "removed (with anonymous volumes)"}`);
  } else {
    console.log("[archive-fixture] no container was started");
  }
}
process.exit(exitCode);
