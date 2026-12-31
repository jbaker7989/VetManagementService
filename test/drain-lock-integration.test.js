// #277 integration: real rolling-deploy CLI processes run at the same time against a fake docker
// whose proxy runs real mkdir, rmdir and sh in a temporary routing volume.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { initFakeStack, readFakeStack } from "./helpers/fake-rollout-docker.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(root, "scripts/rolling-deploy.js");
const REFUSED = /^Another rollout command holds the lock \((drain|add|roll|rollback) \S+ on .+, pid \d+, since \d{4}-\d\d-\d\dT[\d:.]+Z\); wait for it to finish, or follow the runbook's stale-lock steps for \/var\/lib\/vet-routing\/roll\.lock$/;

function stack(t, stopMs = 700, lockContenders = 0) {
  const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), "vet-277-int-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, "state");
  initFakeStack(state);
  writeFileSync(path.join(dir, "docker"),
    `#!/bin/sh\nexec "${process.execPath}" "${path.join(root, "test/helpers/fake-rollout-docker.js")}" "$@"\n`);
  chmodSync(path.join(dir, "docker"), 0o755);
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DOCKER_STATE: state,
    FAKE_DOCKER_STOP_MS: String(stopMs), FAKE_DOCKER_LOCK_CONTENDERS: String(lockContenders),
    VET_ROLL_READY_MS: "5000" };
  return { state, env, lockDir: path.join(state, "vet-routing", "roll.lock") };
}

const cli = (args, env) => new Promise((resolve) => {
  execFile(process.execPath, [script, ...args], { env, timeout: 60_000 }, (error, stdout, stderr) =>
    resolve({ args: args.join(" "), code: error ? error.code : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
});

test("#277 AC2 integration: two drains at once, exactly one goes ahead and the pool keeps a ready replica", async (t) => {
  // Hold both processes immediately before the real atomic mkdir lock acquisition. Without this
  // barrier, slow CI scheduling can let one complete before the other has reached the lock.
  const s = stack(t, 700, 2);
  const results = await Promise.all([cli(["drain", "app1"], s.env), cli(["drain", "app2"], s.env)]);
  const won = results.filter(({ code }) => code === 0);
  const lost = results.filter(({ code }) => code !== 0);
  assert.equal(won.length, 1, JSON.stringify(results));
  assert.equal(lost.length, 1, JSON.stringify(results));
  assert.match(lost[0].stderr, REFUSED);
  assert.match(lost[0].stderr, /\(drain app[12] on /);
  assert.ok(!lost[0].stderr.includes(lost[0].args), "the refusal names the other command, not itself");
  const drained = won[0].args.split(" ")[1];
  assert.equal(won[0].stdout, `Draining ${drained}`);
  const after = readFakeStack(s.state);
  assert.equal(after.pool.length, 1);
  assert.notEqual(after.pool[0], drained);
  assert.deepEqual(after.running, after.pool, "the remaining pool member is still running");
  assert.equal(after.events.filter((event) => event.startsWith("stop-end")).length, 1);
  assert.equal(existsSync(s.lockDir), false, "the winner released the lock");
});

test("#277 AC1 integration: concurrent drain, roll, add and rollback commands are serialised", async (t) => {
  const s = stack(t, 400);
  const results = await Promise.all([
    cli(["drain", "app1"], s.env), cli(["roll", "next"], s.env), cli(["add", "app3"], s.env), cli(["rollback", "previous"], s.env),
  ]);
  const won = results.filter(({ code }) => code === 0);
  assert.equal(won.length, 1, JSON.stringify(results));
  for (const refused of results.filter(({ code }) => code !== 0)) {
    assert.match(refused.stderr, REFUSED, refused.args);
    assert.ok(refused.stderr.includes(`(${won[0].args} on `), `${refused.args} names the running ${won[0].args}`);
  }
  assert.equal(existsSync(s.lockDir), false);
  assert.ok(readFakeStack(s.state).pool.length >= 1);
});

test("#277 AC1 integration: a SIGKILLed holder leaves a lock that names it, and the runbook steps clear it", async (t) => {
  const s = stack(t, 10_000);
  const child = spawn(process.execPath, [script, "drain", "app1"], { env: s.env, stdio: "ignore" });
  for (let i = 0; i < 200 && !readFakeStack(s.state).events.some((event) => event.startsWith("stop-begin")); i++) await delay(25);
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(existsSync(s.lockDir), true);
  const refused = await cli(["add", "app1"], { ...s.env, FAKE_DOCKER_STOP_MS: "0" });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, REFUSED);
  assert.ok(refused.stderr.includes(`(drain app1 on ${os.hostname()}, pid ${child.pid}, since `), refused.stderr);

  // The runbook's stale-lock steps: read the holder, confirm its process is gone, remove the record and the directory.
  const holder = JSON.parse(readFileSync(path.join(s.lockDir, "holder"), "utf8"));
  assert.throws(() => process.kill(holder.pid, 0), { code: "ESRCH" });
  rmSync(path.join(s.lockDir, "holder"));
  rmdirSync(s.lockDir);
  const after = await cli(["drain", "app1"], { ...s.env, FAKE_DOCKER_STOP_MS: "0" });
  assert.equal(after.code, 0, after.stderr);
  assert.equal(existsSync(s.lockDir), false);
});
