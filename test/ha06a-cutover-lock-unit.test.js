// Round 20 validation V8: the database cutover (#275) shares #277's holder-record rollout lock,
// so a refused rollout names the cutover, a refused cutover names the rollout, and release
// removes only the cutover's own lock.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFakeDocker, initFakeStack } from "./helpers/fake-rollout-docker.js";

const LOCK = "/var/lib/vet-routing/roll.lock";
const cutover = await import("../scripts/db-cutover.js");
const rollout = await import("../scripts/rolling-deploy.js");

function harness(t) {
  const state = mkdtempSync(path.join(os.tmpdir(), "vet-r20-v8-"));
  const backups = mkdtempSync(path.join(os.tmpdir(), "vet-r20-v8-backups-"));
  t.after(() => {
    rmSync(state, { recursive: true, force: true });
    rmSync(backups, { recursive: true, force: true });
  });
  initFakeStack(state);
  const calls = [];
  const fake = createFakeDocker(state, { onCall: (argv) => calls.push(argv) });
  return { state, backups, calls, run: fake, lockDir: path.join(state, "vet-routing", "roll.lock") };
}

test("V8 unit: a cutover refused by a rollout lock names its holder and the stale-lock steps", async (t) => {
  const h = harness(t);
  mkdirSync(h.lockDir);
  const record = JSON.stringify({ command: "drain app1", host: "ops-host", pid: 4242, since: "2026-12-28T10:00:00.000Z", token: "t1" });
  writeFileSync(path.join(h.lockDir, "holder"), `${record}\n`);
  await assert.rejects(cutover.main(["cutover", "next", h.backups], { run: h.run }), (error) => {
    assert.equal(error.message,
      "Another rollout command holds the lock (drain app1 on ops-host, pid 4242, since 2026-12-28T10:00:00.000Z); " +
      "wait for it to finish, or follow the runbook's stale-lock steps for /var/lib/vet-routing/roll.lock");
    return true;
  });
  assert.equal(readFileSync(path.join(h.lockDir, "holder"), "utf8"), `${record}\n`, "the holder's record is untouched");
  assert.equal(h.calls.filter((argv) => argv.includes(LOCK)).length, 1, "only the acquire attempt touched the lock");
});

test("V8 unit: a cutover records itself as the holder, so a refused rollout names it, and releases its own lock", async (t) => {
  const h = harness(t);
  t.mock.method(console, "log", () => {});
  let refusal;
  const run = async (file, argv, options) => {
    // While the cutover holds the lock, a drain is refused and must name the cutover.
    if (!refusal && argv.some((word) => String(word).endsWith("/cutover-pool"))) {
      refusal = await rollout.main(["drain", "app2"], { run: h.run }).then(() => null, (error) => error.message);
    }
    return h.run(file, argv, options);
  };
  await assert.rejects(cutover.main(["cutover", "next", h.backups], { run }), /Invalid nginx pool/);
  assert.match(refusal ?? "", /^Another rollout command holds the lock \(cutover next on [A-Za-z0-9_.-]+, pid \d+, since [\dTZ:.-]+\)/);
  assert.equal(existsSync(h.lockDir), false, "the cutover removed its own record and lock");
});

test("V8 unit: a cutover whose lock was taken over leaves the lock in place and says so", async (t) => {
  const h = harness(t);
  const errors = t.mock.method(console, "error", () => {});
  const foreign = JSON.stringify({ command: "drain app1", host: "ops-host", pid: 1, since: "2026-12-28T10:00:00.000Z", token: "x" });
  const run = async (file, argv, options) => {
    if (argv.some((word) => String(word).endsWith("/cutover-pool"))) writeFileSync(path.join(h.lockDir, "holder"), `${foreign}\n`);
    return h.run(file, argv, options);
  };
  await assert.rejects(cutover.main(["cutover", "next", h.backups], { run }), /Invalid nginx pool/);
  assert.equal(readFileSync(path.join(h.lockDir, "holder"), "utf8"), `${foreign}\n`);
  assert.match(errors.mock.calls.map((call) => call.arguments.join(" ")).join("\n"), /stale-lock steps/);
});

test("V8 unit: the cutover runbook points to the rollout stale-lock steps", async () => {
  const runbook = readFileSync(new URL("../docs/devops/production-runbook.md", import.meta.url), "utf8");
  const section = runbook.slice(runbook.indexOf("### Database cutover for an incompatible schema"), runbook.indexOf("## Shutdown behaviour"));
  assert.doesNotMatch(section, /empty lock directory/);
  assert.match(section, /stale-lock steps/);
});
