// #267 unit: deadLocalHolder (lib/archive/localLock.js) reclaims only a provably dead, valid, positive PID on this host.
// A non-positive PID addresses a process group (process.kill(-n, 0) can throw ESRCH), and a PID outside the platform's
// range makes process.kill throw ERR_INVALID_ARG_TYPE; neither proves that a holder is dead, so both are malformed and
// never reclaimed. Synthetic records only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { deadLocalHolder, lockRecord, reclaimStaleLock } from "../lib/archive/localLock.js";

const host = os.hostname();
const at = "2026-12-27T00:00:00.000Z";
// The PID of a child that has already exited: a real dead positive PID.
const exitedPid = () => {
  const child = spawnSync(process.execPath, ["-e", ""], { timeout: 30000 });
  assert.equal(child.status, 0);
  return child.pid;
};

const MALFORMED_PIDS = {
  "-999999": -999999, "-1": -1, "0": 0, "-0": -0, "1.5": 1.5, NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY,
  "a string": "4242", "an unsafe integer": 2 ** 53 + 2, "beyond pid_t": 2 ** 31, "a bigint-like huge number": 1e21,
  null: null, missing: undefined,
};

test("267 unit (AC1/AC3): non-positive, non-integer, unsafe and out-of-range PIDs on this host are malformed, never dead", () => {
  for (const [label, pid] of Object.entries(MALFORMED_PIDS)) {
    assert.equal(deadLocalHolder({ pid, host, at }), false, `pid ${label} is never reclaimable`);
  }
});

test("267 unit (AC2/AC3): a dead positive same-host PID is reclaimable; live, remote and unknown-host holders are not", () => {
  const dead = exitedPid();
  assert.equal(deadLocalHolder({ pid: dead, host, at }), true, "an exited child's PID on this host is stale");
  assert.equal(deadLocalHolder({ pid: process.pid, host, at }), false, "this live process");
  assert.equal(deadLocalHolder({ pid: dead, host: "other-host.invalid", at }), false, "a remote host");
  assert.equal(deadLocalHolder({ pid: dead, at }), false, "an older record with no host");
  for (const holder of [null, undefined, 42, "text", []]) assert.equal(deadLocalHolder(holder), false, `holder ${JSON.stringify(holder)}`);
});

test("267 unit (AC1/AC3): the guarded reclaim refuses an observed non-positive-PID record and leaves its bytes unchanged", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-267-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "north.lock");
  for (const pid of [-999999, 0, 2 ** 31]) {
    const observed = lockRecord({ pid, host, at });
    await writeFile(file, observed);
    assert.equal(await reclaimStaleLock(file, observed), false, `pid ${pid} is not reclaimed`);
    assert.equal(await readFile(file, "utf8"), observed, `pid ${pid} record is byte-for-byte unchanged`);
  }
});
