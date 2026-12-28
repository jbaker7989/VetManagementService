// #277 reproduction: two concurrent `drain` commands through the real CLI, with a fake docker on PATH.
// Usage: node specs/277-drain-lock/evidence/drain-lock-repro.mjs
import { execFile, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { initFakeStack, readFakeStack } from "../../../test/helpers/fake-rollout-docker.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fake = path.join(root, "test/helpers/fake-rollout-docker.js");
const run = promisify(execFile);

function stack() {
  const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), "vet-277-"));
  const bin = path.join(dir, "bin");
  const state = path.join(dir, "state");
  initFakeStack(state);
  writeFileSync(path.join(dir, "docker"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(path.join(dir, "docker"), 0o755);
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DOCKER_STATE: state, FAKE_DOCKER_STOP_MS: "1500" };
  return { dir, state, env };
}
const cli = (script, args, env) => run(process.execPath, [script, ...args], { env }).then(
  ({ stdout, stderr }) => ({ code: 0, stdout: stdout.trim(), stderr: stderr.trim() }),
  (error) => ({ code: error.code, stdout: error.stdout.trim(), stderr: error.stderr.trim() }));
const script = path.join(root, "scripts/rolling-deploy.js");

console.log(`# base ${process.env.BASE ?? "(working tree)"}`);
console.log("## 1. Two drains at once (drain app1 and drain app2) with the current lock");
{
  const s = stack();
  const results = await Promise.all([cli(script, ["drain", "app1"], s.env), cli(script, ["drain", "app2"], s.env)]);
  for (const [i, r] of results.entries()) console.log(`drain ${["app1", "app2"][i]}: exit ${r.code} stdout=${JSON.stringify(r.stdout)} stderr=${JSON.stringify(r.stderr)}`);
  const after = readFakeStack(s.state);
  console.log(`pool after: ${after.pool.join(" ")}; running: ${after.running.join(" ")}; lock left: ${existsSync(path.join(s.state, "vet-routing/roll.lock"))}`);
  rmSync(s.dir, { recursive: true, force: true });
}

console.log("\n## 2. Counterfactual: the same race with the mkdir/rmdir lock removed from a scratch copy");
{
  const s = stack();
  const copy = path.join(s.dir, "rolling-deploy-nolock.js");
  writeFileSync(copy, readFileSync(script, "utf8")
    .replace(/await proxy\(\["mkdir", LOCK\][^;]*;/, "")
    .replace(/await proxy\(\["rmdir", LOCK\][^;]*;/, ""));
  const results = await Promise.all([cli(copy, ["drain", "app1"], s.env), cli(copy, ["drain", "app2"], s.env)]);
  for (const [i, r] of results.entries()) console.log(`drain ${["app1", "app2"][i]}: exit ${r.code} stderr=${JSON.stringify(r.stderr)}`);
  const after = readFakeStack(s.state);
  console.log(`pool after: "${after.pool.join(" ")}"; running: "${after.running.join(" ")}"`);
  rmSync(s.dir, { recursive: true, force: true });
}

console.log("\n## 3. A drain killed with SIGKILL while it holds the lock, then the next command");
{
  const s = stack();
  const child = spawn(process.execPath, [script, "drain", "app1"], { env: { ...s.env, FAKE_DOCKER_STOP_MS: "5000" }, stdio: "ignore" });
  for (let i = 0; i < 100 && !readFakeStack(s.state).events.some((e) => e.startsWith("stop-begin")); i++) await delay(50);
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));
  const lock = path.join(s.state, "vet-routing/roll.lock");
  console.log(`lock left after SIGKILL: ${existsSync(lock)}; contents: ${JSON.stringify(existsSync(lock) ? readdirSync(lock) : null)}`);
  const next = await cli(script, ["add", "app1"], s.env);
  console.log(`next command (add app1): exit ${next.code} stderr=${JSON.stringify(next.stderr)}`);
  rmSync(s.dir, { recursive: true, force: true });
}
