// #267 integration: a real checkpoint directory and a real separate contender process (test/helpers/checkpointOwner.js).
// A same-host lock record with a non-positive or out-of-range PID stays byte-for-byte unchanged and the contender gets
// ARCHIVE_LOCKED; a record from a dead positive PID is still reclaimed and the contender acquires. Nothing is mocked.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { spawnOwner, tempDir } from "./helpers/checkpointOwner.js";

const lockOf = (dir) => path.join(dir, "north.lock");
const record = (pid, extra = {}) => JSON.stringify({ pid, host: os.hostname(), at: "2026-12-27T00:00:00.000Z", ...extra });

test("267 integration (AC1/AC3/AC6): a real contender is refused with ARCHIVE_LOCKED by non-positive and out-of-range PID locks, which stay unchanged", async (t) => {
  const records = {
    "pid -999999": record(-999999),
    "pid -1": record(-1),
    "pid 0": record(0),
    "pid -999999 with a token": record(-999999, { token: "11111111-1111-4111-8111-111111111111" }),
    "pid 2^31": record(2 ** 31),
  };
  for (const [kind, text] of Object.entries(records)) {
    const dir = await tempDir(t, "vet-267-int-");
    await writeFile(lockOf(dir), text);
    const contender = await spawnOwner(t, dir, "c267");
    assert.deepEqual(await contender.send("acquire"), { r: "NO ARCHIVE_LOCKED" }, `${kind} lock is protected`);
    assert.equal(readFileSync(lockOf(dir), "utf8"), text, `${kind} lock bytes are unchanged`);
    assert.equal(existsSync(`${lockOf(dir)}.reclaim`), false, "no guard is left behind");
    await contender.exit();
  }
});

test("267 integration (AC2): a dead positive same-host PID lock is reclaimed and the real contender acquires", async (t) => {
  const exited = spawnSync(process.execPath, ["-e", ""], { timeout: 30000 });
  assert.equal(exited.status, 0);
  const dir = await tempDir(t, "vet-267-dead-");
  const stale = record(exited.pid);
  await writeFile(lockOf(dir), stale);
  const contender = await spawnOwner(t, dir, "d267");
  assert.deepEqual(await contender.send("acquire"), { r: "GOT" }, "the dead holder's lock is reclaimed");
  const held = JSON.parse(readFileSync(lockOf(dir), "utf8"));
  assert.notEqual(readFileSync(lockOf(dir), "utf8"), stale);
  assert.ok(Number.isSafeInteger(held.pid) && held.pid > 0 && held.pid !== exited.pid, "the contender's own record replaced it");
  assert.deepEqual(await contender.send("release"), { r: "RELEASED" });
  assert.equal(existsSync(lockOf(dir)), false);
  await contender.exit();
});
