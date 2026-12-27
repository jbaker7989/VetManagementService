// #266 integration: real separate archiver processes on a real checkpoint directory. A stale release from an earlier
// owner process must never evict the current owner process, and protected lock records are never reclaimed.
// Processes act only on command files (test/helpers/checkpointOwner.js), so every interleaving is exact. Nothing is mocked.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { spawnOwner, tempDir } from "./helpers/checkpointOwner.js";

const lockOf = (dir) => path.join(dir, "north.lock");
const DEAD_PID = 2 ** 22 + 26602;

test("266 integration (AC3/AC5): a stale release from an earlier owner process cannot evict the current owner process, and the next process acquires after the owner releases", async (t) => {
  const dir = await tempDir(t, "vet-266-int-");
  const [a, b, c, d] = await Promise.all(["A", "B", "C", "D"].map((name) => spawnOwner(t, dir, name)));
  assert.deepEqual(await a.send("acquire"), { r: "GOT" });
  assert.deepEqual(await a.send("release"), { r: "RELEASED" });
  assert.deepEqual(await b.send("acquire"), { r: "GOT" }, "B acquires after A's rightful release");
  const owned = readFileSync(lockOf(dir), "utf8");
  assert.deepEqual(await a.send("release"), { r: "RELEASED" }, "A's stale second release resolves");
  assert.equal(existsSync(lockOf(dir)), true, "B's lock survives A's stale release");
  assert.equal(readFileSync(lockOf(dir), "utf8"), owned, "B's lock record is byte-for-byte unchanged");
  assert.deepEqual(await c.send("acquire"), { r: "NO ARCHIVE_LOCKED" }, "C is refused while B holds");
  assert.deepEqual(await b.send("release"), { r: "RELEASED" });
  assert.equal(existsSync(lockOf(dir)), false, "B's rightful release removes its lock");
  assert.deepEqual(await d.send("acquire"), { r: "GOT" }, "D acquires after B released");
  assert.notEqual(JSON.parse(readFileSync(lockOf(dir), "utf8")).token, JSON.parse(owned).token, "D's acquisition has its own owner token");
  assert.deepEqual(await d.send("release"), { r: "RELEASED" });
  assert.equal(existsSync(lockOf(dir)), false);
  await Promise.all([a, b, c, d].map((owner) => owner.exit()));
});

test("266 integration (AC2/AC4): owner releases racing stale-lock contenders never leave two processes holding", async (t) => {
  const TRIALS = 12;
  const CONTENDERS = 4;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const dir = await tempDir(t, "vet-266-race-");
    const [a, b, ...contenders] = await Promise.all(Array.from({ length: CONTENDERS + 2 }, (_, i) => spawnOwner(t, dir, `t${trial}p${i}`)));
    await a.send("acquire");
    await a.send("release");
    assert.deepEqual(await b.send("acquire"), { r: "GOT" });
    // A's stale release and every contender start back to back; B holds throughout.
    const outcomes = await Promise.all([a.post("release"), ...contenders.map((owner) => owner.post("acquire"))]);
    assert.deepEqual(outcomes[0], { r: "RELEASED" });
    assert.deepEqual(outcomes.slice(1), Array(CONTENDERS).fill({ r: "NO ARCHIVE_LOCKED" }), `trial ${trial}: nobody joins B as a second owner`);
    assert.deepEqual(await b.send("release"), { r: "RELEASED" });
    assert.equal(existsSync(lockOf(dir)), false);
    await Promise.all([a, b, ...contenders].map((owner) => owner.exit()));
  }
});

test("266 integration (AC4): live, remote, unknown-host, malformed and non-integer-pid locks are never reclaimed by a real contender process", async (t) => {
  const records = {
    live: JSON.stringify({ pid: process.pid, host: os.hostname(), at: "2026-12-27T00:00:00.000Z" }),
    remote: JSON.stringify({ pid: DEAD_PID, host: "other-host.invalid", at: "2026-12-27T00:00:00.000Z" }),
    unknownHost: JSON.stringify({ pid: DEAD_PID, at: "2026-12-27T00:00:00.000Z" }),
    nonIntegerPid: JSON.stringify({ pid: 1.5, host: os.hostname(), at: "2026-12-27T00:00:00.000Z" }),
    malformed: "{not json",
    empty: "",
  };
  for (const [kind, record] of Object.entries(records)) {
    const dir = await tempDir(t, `vet-266-protected-${kind}-`);
    await writeFile(lockOf(dir), record);
    const contender = await spawnOwner(t, dir, kind);
    assert.deepEqual(await contender.send("acquire"), { r: "NO ARCHIVE_LOCKED" }, `${kind} lock is protected`);
    assert.equal(readFileSync(lockOf(dir), "utf8"), record, `${kind} lock bytes are unchanged`);
    assert.equal(existsSync(`${lockOf(dir)}.reclaim`), false, "no guard is left behind");
    await contender.exit();
  }
});
