// #266 unit: a directory checkpoint lock is removable only by the owner that acquired it. Behaviour through the public
// lib/archive/checkpoint.js API on a real temporary directory, in one process. (The pure owner-match helpers are
// unit-tested in test/local-lock-unit.test.js.)
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { openCheckpoint } from "../lib/archive/checkpoint.js";

const CLINIC = "north";
const LOCKED = { name: "ArchiveError", code: "ARCHIVE_LOCKED", message: "Archive checkpoint is locked by another archiver" };
const DEAD_PID = 2 ** 22 + 26601;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function checkpointDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-266-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, lock: path.join(dir, `${CLINIC}.lock`), guard: path.join(dir, `${CLINIC}.lock.reclaim`) };
}
const open = (dir) => openCheckpoint(dir, { clinicId: CLINIC });
const settled = (promise) => {
  const state = { done: false };
  promise.then(() => { state.done = true; }, () => { state.done = true; });
  return state;
};
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("266 unit (AC3): a stale handle's second release does not remove a later owner's lock", async (t) => {
  const { dir, lock } = await checkpointDir(t);
  const a = await open(dir); // 1
  await a.release(); // 2
  assert.equal(existsSync(lock), false, "A's rightful release removes its lock");
  const b = await open(dir); // 3
  const owned = await readFile(lock, "utf8");
  await a.release(); // 4: stale handle, second release
  assert.equal(existsSync(lock), true, "B's lock survives A's stale release");
  assert.equal(await readFile(lock, "utf8"), owned, "B's lock record is byte-for-byte unchanged");
  await assert.rejects(open(dir), LOCKED, "C is refused while B holds"); // 5
  await b.release();
  assert.equal(existsSync(lock), false);
});

test("266 unit (AC2): release leaves a lock that another owner now holds byte-for-byte untouched", async (t) => {
  const { dir, lock } = await checkpointDir(t);
  const a = await open(dir);
  // Another live owner's record now sits at the path (same pid and host, different acquisition).
  const mine = JSON.parse(await readFile(lock, "utf8"));
  const foreign = JSON.stringify({ ...mine, at: "2026-12-27T00:00:00.000Z", token: "00000000-0000-4000-8000-000000000000" });
  await writeFile(lock, foreign);
  await a.release();
  assert.equal(existsSync(lock), true, "a release whose owner does not match removes nothing");
  assert.equal(await readFile(lock, "utf8"), foreign, "the other owner's record is byte-for-byte unchanged");
  await assert.rejects(open(dir), LOCKED);
});

test("266 unit (AC2/AC5): release is idempotent and the next opener acquires after a normal release", async (t) => {
  const { dir, lock } = await checkpointDir(t);
  const a = await open(dir);
  assert.equal(await a.release(), undefined, "release still resolves undefined");
  assert.equal(await a.release(), undefined, "a second release on the same handle is a no-op");
  assert.equal(existsSync(lock), false);
  const b = await open(dir);
  assert.equal(existsSync(lock), true, "the next opener acquires");
  await b.release();
  assert.equal(existsSync(lock), false);
});

test("266 unit (AC1): every acquisition writes a fresh owner token with pid, host and at", async (t) => {
  const { dir, lock } = await checkpointDir(t);
  const records = [];
  for (let i = 0; i < 2; i += 1) {
    const handle = await open(dir);
    records.push(JSON.parse(await readFile(lock, "utf8")));
    await handle.release();
  }
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), ["at", "host", "pid", "token"]);
    assert.equal(record.pid, process.pid);
    assert.equal(record.host, os.hostname());
    assert.match(record.token, UUID);
  }
  assert.notEqual(records[0].token, records[1].token, "two acquisitions by one process never share a token");
});

test("266 unit (AC2): a failed open removes only its own lock and the next opener sees the same checkpoint error", async (t) => {
  const { dir, lock } = await checkpointDir(t);
  await writeFile(path.join(dir, `${CLINIC}.checkpoint.json`), "{not json");
  await assert.rejects(open(dir), { code: "ARCHIVE_CHECKPOINT_INVALID" });
  assert.equal(existsSync(lock), false, "the creator's own lock is removed");
  await assert.rejects(open(dir), { code: "ARCHIVE_CHECKPOINT_INVALID" }, "not ARCHIVE_LOCKED: nothing was left behind");
});

test("266 unit (AC5): release waits for a busy guard, and leaves the lock in place when the guard never clears", async (t) => {
  const { dir, lock, guard } = await checkpointDir(t);
  // (a) A guard held briefly (a reclaimer or another releaser) delays the release; it does not bypass it.
  const a = await open(dir);
  await writeFile(guard, "");
  const releasing = a.release();
  const state = settled(releasing);
  await tick(40);
  assert.equal(state.done, false, "release waits while the guard is held");
  assert.equal(existsSync(lock), true, "the lock is not removed outside the guard");
  await rm(guard);
  assert.equal(await releasing, undefined);
  assert.equal(existsSync(lock), false, "the release completes once the guard clears");
  // (b) A guard left by a crash never clears: release resolves, leaves the lock (fail-safe) and does not throw.
  const b = await open(dir);
  await writeFile(guard, "");
  const started = Date.now();
  assert.equal(await b.release(), undefined);
  assert.ok(Date.now() - started < 5000, "the wait is bounded");
  assert.equal(existsSync(lock), true, "the lock stays in place while the guard is stuck");
  await assert.rejects(open(dir), LOCKED, "contenders stay refused until an operator clears the guard");
});

test("266 unit (AC5): a release that met a stuck guard can be retried on the same handle once the guard clears, and removes only its own lock", async (t) => {
  const { dir, lock, guard } = await checkpointDir(t);
  const a = await open(dir);
  const mine = await readFile(lock, "utf8");
  await writeFile(guard, "");
  assert.equal(await a.release(), undefined, "a release that times out on the guard resolves without throwing");
  assert.equal(await readFile(lock, "utf8"), mine, "and leaves A's lock in place (fail-safe)");
  await rm(guard); // an operator clears the stuck guard
  assert.equal(await a.release(), undefined);
  assert.equal(existsSync(lock), false, "the same handle's retried release now removes its own lock");
  assert.equal(existsSync(guard), false);
  const b = await open(dir);
  const owned = await readFile(lock, "utf8");
  assert.notEqual(JSON.parse(owned).token, JSON.parse(mine).token);
  await a.release(); // A, now stale, releases yet again
  assert.equal(await readFile(lock, "utf8"), owned, "a retried stale release never removes B's lock");
  await assert.rejects(open(dir), LOCKED);
  await b.release();
  assert.equal(existsSync(lock), false);
  const c = await open(dir);
  assert.equal(existsSync(lock), true, "the lane is reacquired after B's rightful release");
  await c.release();
});

test("266 unit (AC4): reclaim removes a dead legacy record without a token, and protected records stay", async (t) => {
  const { dir, lock, guard } = await checkpointDir(t);
  await writeFile(lock, JSON.stringify({ pid: DEAD_PID, host: os.hostname(), at: "2026-12-12T00:00:00.000Z" }));
  const handle = await open(dir);
  assert.match(JSON.parse(await readFile(lock, "utf8")).token, UUID, "a dead legacy holder is reclaimed and replaced by a tokened record");
  assert.equal(existsSync(guard), false, "the guard is removed after the reclaim");
  await handle.release();
  for (const record of [
    JSON.stringify({ pid: process.pid, host: os.hostname(), at: "x", token: "00000000-0000-4000-8000-000000000001" }),
    JSON.stringify({ pid: DEAD_PID, host: "other-host.invalid", at: "x" }),
    JSON.stringify({ pid: DEAD_PID, at: "x" }),
    JSON.stringify({ pid: 1.5, host: os.hostname(), at: "x" }),
    "{not json",
    "",
  ]) {
    await writeFile(lock, record);
    await assert.rejects(open(dir), LOCKED, `protected: ${record || "<empty>"}`);
    assert.equal(await readFile(lock, "utf8"), record, "the protected record is unchanged");
    assert.equal(existsSync(guard), false);
  }
});
