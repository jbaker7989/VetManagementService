// #277 unit: the rollout lock is taken before any action, released on success and on failure,
// and a command that finds it held is refused with a clear message.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFakeDocker, initFakeStack, readFakeStack } from "./helpers/fake-rollout-docker.js";

const LOCK = "/var/lib/vet-routing/roll.lock";
const rollout = await import("../scripts/rolling-deploy.js");

function harness(t, setup, options = {}) {
  const state = mkdtempSync(path.join(os.tmpdir(), "vet-277-unit-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  initFakeStack(state, setup);
  const calls = [];
  const fake = createFakeDocker(state, { onCall: (argv) => calls.push(argv), ...options });
  const lockDir = path.join(state, "vet-routing", "roll.lock");
  return { state, calls, lockDir, run: fake, lockCalls: () => calls.filter((argv) => argv.includes(LOCK)) };
}

const touchesLock = (argv) => argv.includes(LOCK);

test("#277 AC1 unit: every action takes the lock before acting and releases it on success", async (t) => {
  t.mock.method(console, "log", () => {});
  for (const [argv, setup] of [
    [["drain", "app2"], undefined],
    [["add", "app3"], undefined],
    [["roll", "next"], undefined],
    [["rollback", "previous"], undefined],
  ]) {
    const h = harness(t, setup);
    await rollout.main(argv, { run: h.run });
    const command = argv.join(" ");
    assert.deepEqual(h.calls[0].slice(-3), ["ps", "-q", "proxy"], `${command}: only the proxy lookup precedes the lock`);
    assert.ok(touchesLock(h.calls[1]), `${command}: the lock is the first proxy command`);
    assert.ok(touchesLock(h.calls.at(-1)), `${command}: releasing the lock is the last command`);
    assert.equal(h.lockCalls().length, 2, `${command}: one acquire and one release`);
    assert.ok(h.calls.length > 3, `${command}: the action ran inside the lock`);
    assert.equal(existsSync(h.lockDir), false, `${command}: the lock is gone afterwards`);
  }
});

test("#277 AC1 unit: a failed action still releases the lock, and a failed release does not hide the failure", async (t) => {
  const failed = harness(t, { running: ["app1"] });
  await assert.rejects(rollout.main(["drain", "app1"], { run: failed.run }), /Cannot drain app1 without a ready peer/);
  assert.ok(touchesLock(failed.calls.at(-1)));
  assert.equal(existsSync(failed.lockDir), false);

  const errors = t.mock.method(console, "error", () => {});
  const stuck = harness(t, { running: ["app1"] });
  let lockCalls = 0;
  const run = async (file, argv, options) => {
    if (argv.includes(LOCK) && ++lockCalls === 2) throw new Error("docker exec failed");
    return stuck.run(file, argv, options);
  };
  await assert.rejects(rollout.main(["drain", "app1"], { run }), /Cannot drain app1 without a ready peer/);
  assert.match(errors.mock.calls.map((call) => call.arguments.join(" ")).join("\n"),
    /could not release the rollout lock.*stale-lock steps/i);
});

test("#277 AC1 unit: a held lock refuses the command with its holder and start time, and touches nothing", async (t) => {
  const h = harness(t);
  mkdirSync(h.lockDir);
  const record = JSON.stringify({ command: "drain app1", host: "ops-host", pid: 4242, since: "2026-12-28T10:00:00.000Z", token: "t1" });
  writeFileSync(path.join(h.lockDir, "holder"), `${record}\n`);
  for (const argv of [["drain", "app2"], ["add", "app3"], ["roll", "next"], ["rollback", "previous"]]) {
    h.calls.length = 0;
    await assert.rejects(rollout.main(argv, { run: h.run }), (error) => {
      assert.equal(error.message,
        "Another rollout command holds the lock (drain app1 on ops-host, pid 4242, since 2026-12-28T10:00:00.000Z); " +
        "wait for it to finish, or follow the runbook's stale-lock steps for /var/lib/vet-routing/roll.lock");
      return true;
    });
    assert.equal(h.calls.length, 2, `${argv.join(" ")}: only the proxy lookup and the lock attempt ran`);
  }
  assert.equal(readFileSync(path.join(h.lockDir, "holder"), "utf8"), `${record}\n`);
  assert.deepEqual(readFakeStack(h.state).pool, ["app1", "app2"]);

  // A lock left by a command killed before it wrote its record, or by an older script.
  rmSync(path.join(h.lockDir, "holder"));
  await assert.rejects(rollout.main(["drain", "app2"], { run: h.run }),
    /^Error: Another rollout command holds the lock \(holder not recorded\); wait for it to finish, or follow the runbook's stale-lock steps/);
  assert.equal(existsSync(h.lockDir), true);
});

test("#277 AC1 unit: the lock records the command without secrets, and release leaves a lock another command now holds", async (t) => {
  t.mock.method(console, "log", () => {});
  let seen;
  const h = harness(t, undefined, {
    onCall: (argv) => {
      if (argv.includes("stop") && !seen) {
        seen = readFileSync(path.join(h.lockDir, "holder"), "utf8");
        writeFileSync(path.join(h.lockDir, "holder"), '{"command":"roll next","token":"other"}\n');
      }
    },
  });
  await assert.rejects(rollout.main(["drain", "app2"], { run: h.run }), /rollout lock now belongs to another command/i);
  const record = JSON.parse(seen);
  assert.deepEqual(Object.keys(record).sort(), ["command", "host", "pid", "since", "token"]);
  assert.equal(record.command, "drain app2");
  assert.equal(record.pid, process.pid);
  assert.equal(record.host, os.hostname());
  assert.ok(Math.abs(Date.parse(record.since) - Date.now()) < 60_000);
  assert.doesNotMatch(seen, /password|secret|DATABASE_URL|postgres:\/\//i);
  assert.equal(readFileSync(path.join(h.lockDir, "holder"), "utf8"), '{"command":"roll next","token":"other"}\n');
});

test("#277 AC1 unit: a malformed or hostile holder record is reported as unreadable, not echoed", () => {
  assert.equal(rollout.describeHolder(""), "holder not recorded");
  assert.equal(rollout.describeHolder("not json"), "holder record unreadable");
  assert.equal(rollout.describeHolder("null"), "holder record unreadable");
  assert.equal(rollout.describeHolder(JSON.stringify({ command: "drain app1", host: "ops\u001b[2Jhost", pid: 1, since: "2026-12-28T10:00:00.000Z" })),
    "holder record unreadable");
  assert.equal(rollout.describeHolder(JSON.stringify({ command: "rm -rf /", host: "ops", pid: 1, since: "2026-12-28T10:00:00.000Z" })),
    "holder record unreadable");
  assert.equal(rollout.describeHolder(JSON.stringify({ command: "drain app1", host: "ops", pid: -1, since: "2026-12-28T10:00:00.000Z" })),
    "holder record unreadable");
  assert.equal(rollout.describeHolder(JSON.stringify({ command: "roll v2.1", host: "ops", pid: 7, since: "2026-12-28T10:00:00.000Z", token: "t" })),
    "roll v2.1 on ops, pid 7, since 2026-12-28T10:00:00.000Z");
});

test("#277 AC1 unit: the runbook documents the refusal and the stale-lock steps", async () => {
  const runbook = await readFile(new URL("../docs/devops/production-runbook.md", import.meta.url), "utf8");
  const section = runbook.match(/^### Rollout lock and stale-lock steps \(#277\)[^]*?(?=^## |$(?![^]))/m)?.[0] ?? "";
  assert.ok(section.includes("Another rollout command holds the lock (drain app1 on ops-host, pid 4242, since 2026-12-28T10:00:00.000Z); " +
    "wait for it to finish, or follow the runbook's stale-lock steps for /var/lib/vet-routing/roll.lock"));
  for (const step of ["cat /var/lib/vet-routing/roll.lock/holder", 'ps -p "$HOLDER_PID"', "http://127.0.0.1:8080/pool",
    "rm -f /var/lib/vet-routing/roll.lock/holder && rmdir /var/lib/vet-routing/roll.lock", "holder not recorded"]) {
    assert.ok(section.includes(step), step);
  }
  assert.ok(runbook.indexOf("## Rolling deploys for replicas (#181)") < runbook.indexOf("### Rollout lock and stale-lock steps (#277)"));
});
