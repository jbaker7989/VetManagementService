// #266 unit: the internal directory-lock primitives (lib/archive/localLock.js). The pure owner-match helpers, and each
// guarded removal path, re-read the lock and remove it only when it is still the caller's (or the exact observed stale)
// record. Behaviour through the public checkpoint API is in test/checkpoint-lock-owner-unit.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  lockRecord, ownsRecord, isOwnPartialRecord, acquireLocalLock, releaseLocalLock, reclaimStaleLock, removeOwnPartialLock,
} from "../lib/archive/localLock.js";

const DEAD_PID = 2 ** 22 + 26603;
const owner = Object.freeze({ token: "11111111-1111-4111-8111-111111111111", pid: 4242, host: "host-a" });
const record = (overrides = {}) => lockRecord({ pid: owner.pid, host: owner.host, at: "2026-12-27T00:00:00.000Z", token: owner.token, ...overrides });

async function lockFile(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-266-locallock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, "north.lock");
}

test("266 unit (AC2): owner match requires the same token, pid and host; anything else is not the caller's lock", () => {
  assert.equal(ownsRecord(record(), owner), true);
  assert.equal(ownsRecord(record({ token: "22222222-2222-4222-8222-222222222222" }), owner), false, "another acquisition");
  assert.equal(ownsRecord(record({ pid: 4243 }), owner), false, "another process");
  assert.equal(ownsRecord(record({ host: "host-b" }), owner), false, "another host");
  assert.equal(ownsRecord(record({ token: undefined }), owner), false, "a legacy record without a token");
  assert.equal(ownsRecord(record(), { ...owner, token: undefined }), false, "an owner without a token matches nothing");
  for (const text of ["", "{not json", "null", "42", "[]"]) assert.equal(ownsRecord(text, owner), false, `malformed: ${text || "<empty>"}`);
  assert.deepEqual(Object.keys(JSON.parse(record())), ["pid", "host", "at", "token"], "the record keeps the legacy fields first and gains token");
});

test("266 unit (AC2): a partial creation write is recognised only as a prefix of the creator's own record", () => {
  const intended = record();
  assert.equal(isOwnPartialRecord("", intended), true, "an empty file our exclusive create made");
  assert.equal(isOwnPartialRecord(intended.slice(0, 17), intended), true);
  assert.equal(isOwnPartialRecord(intended, intended), true);
  assert.equal(isOwnPartialRecord(record({ token: "22222222-2222-4222-8222-222222222222" }), intended), false);
  assert.equal(isOwnPartialRecord(`${intended}x`, intended), false);
});

test("266 unit (AC2/AC5): an owner release removes only a matching record and reports why it left any other", async (t) => {
  const file = await lockFile(t);
  const mine = await acquireLocalLock(file);
  const text = await readFile(file, "utf8");
  assert.ok(ownsRecord(text, mine));
  assert.equal(await releaseLocalLock(file, { ...mine, token: "22222222-2222-4222-8222-222222222222" }), "not_owner");
  assert.equal(await readFile(file, "utf8"), text, "a mismatching release leaves the record byte-for-byte");
  assert.equal(await releaseLocalLock(file, mine), "released");
  assert.equal(existsSync(file), false);
  assert.equal(await releaseLocalLock(file, mine), "absent", "a repeated release finds nothing to remove");
  const next = await acquireLocalLock(file);
  assert.notEqual(next.token, mine.token);
  await writeFile(`${file}.reclaim`, "");
  assert.equal(await releaseLocalLock(file, next, { waitMs: 30 }), "guard_busy", "a stuck guard leaves the lock in place");
  assert.equal(existsSync(file), true);
  await rm(`${file}.reclaim`);
  assert.equal(await releaseLocalLock(file, next), "released");
  assert.equal(existsSync(`${file}.reclaim`), false, "every guarded operation removes its guard");
});

test("266 unit (AC4): reclaim removes only the exact stale record observed, never one that changed since", async (t) => {
  const file = await lockFile(t);
  const host = os.hostname();
  const observed = lockRecord({ pid: DEAD_PID, host, at: "2026-12-12T00:00:00.000Z" });
  const replaced = lockRecord({ pid: DEAD_PID + 1, host, at: "2026-12-12T00:00:01.000Z" });
  await writeFile(file, replaced);
  assert.equal(await reclaimStaleLock(file, observed), false, "the record changed after it was observed");
  assert.equal(await readFile(file, "utf8"), replaced);
  assert.equal(await reclaimStaleLock(file, replaced), true, "the exact observed dead record is reclaimed");
  assert.equal(existsSync(file), false);
  const live = lockRecord({ pid: process.pid, host, at: "2026-12-12T00:00:02.000Z" });
  await writeFile(file, live);
  assert.equal(await reclaimStaleLock(file, live), false, "an observed record whose holder is alive is never reclaimed");
  assert.equal(await readFile(file, "utf8"), live);
  await writeFile(`${file}.reclaim`, "");
  await writeFile(file, observed);
  assert.equal(await reclaimStaleLock(file, observed), false, "a busy guard fails safe");
  assert.equal(await readFile(file, "utf8"), observed);
});

test("266 unit (AC2): creation write-failure cleanup removes only the creator's own partial record", async (t) => {
  const file = await lockFile(t);
  const intended = record();
  await writeFile(file, "");
  assert.equal(await removeOwnPartialLock(file, intended), true, "an empty file from our exclusive create is removed");
  assert.equal(existsSync(file), false);
  await writeFile(file, intended.slice(0, 20));
  assert.equal(await removeOwnPartialLock(file, intended), true, "a partial write of our record is removed");
  const other = record({ token: "33333333-3333-4333-8333-333333333333" });
  await writeFile(file, other);
  assert.equal(await removeOwnPartialLock(file, intended), false, "anyone else's record stays");
  assert.equal(await readFile(file, "utf8"), other);
});
